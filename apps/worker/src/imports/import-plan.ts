import {
    fillBlanks,
    fitNote,
    leadChanges,
    type LeadChanges,
    type LeadDetails,
    type LeadExtra,
    type ParsedImportRow,
    type StoredLeadDetails,
} from '@app/common';
import type { ImportSummary } from '@app/contracts';
import { ImportRowOutcome } from '@app/prisma';

// ----- Checking: what will happen to each row, without saving anything -----

/** What the database and the file so far say about the people in the rows being judged. */
export interface CheckContext {
    /** Email -> the row number where the file first had it. */
    firstRowOfEmail: Map<string, number>;
    /** Email -> the lead that already has it, and the phone it has. */
    existing: Map<string, { id: number; phone: string | null }>;
    /** Leads that are in a run that is still going. */
    withActiveRun: Set<number>;
    blockedEmails: Set<string>;
    blockedPhones: Set<string>;
}

export interface RowVerdict {
    outcome: ImportRowOutcome;
    /** Why the row was rejected, or what was left out of it. */
    note: string | null;
}

/**
 * Decides what a row will become and counts it in `summary`. Rows must be judged in file order,
 * because the first row of an email is the lead and later ones are merged into it.
 */
export function judgeRow(
    rowNumber: number,
    parsed: ParsedImportRow,
    context: CheckContext,
    summary: ImportSummary,
): RowVerdict {
    if (!parsed.ok) {
        summary.rejected++;
        return {
            outcome: ImportRowOutcome.REJECTED,
            note: fitNote(parsed.reason),
        };
    }

    const { lead, warnings } = parsed;
    const notes = [...warnings];

    const firstRow = context.firstRowOfEmail.get(lead.email);
    if (firstRow !== undefined) {
        summary.duplicate++;
        notes.unshift(`Same email as row ${firstRow}; merged into that lead`);
        return {
            outcome: ImportRowOutcome.DUPLICATE,
            note: fitNote(notes.join('; ')),
        };
    }
    context.firstRowOfEmail.set(lead.email, rowNumber);

    const existing = context.existing.get(lead.email);
    if (existing && context.withActiveRun.has(existing.id)) {
        summary.inActiveRun++;
        notes.push(
            'Already in a run that is still going; not enrolled again and its details are left as they are',
        );
        return {
            outcome: ImportRowOutcome.IN_ACTIVE_RUN,
            note: fitNote(notes.join('; ')),
        };
    }

    let outcome: ImportRowOutcome = ImportRowOutcome.NEW;
    if (existing) {
        outcome = ImportRowOutcome.UPDATE;
        summary.update++;
    } else {
        summary.new++;
    }

    // What the lead will have once saved: a blank in the file never erases the phone a lead already has.
    const phone = lead.phone ?? existing?.phone ?? null;
    if (!phone) summary.withoutPhone++;
    if (context.blockedEmails.has(lead.email)) {
        summary.emailBlocked++;
        notes.push(
            'Email is on the do-not-contact list; no emails will be sent',
        );
    }
    if (phone && context.blockedPhones.has(phone)) {
        summary.whatsappBlocked++;
        notes.push(
            'Phone is on the do-not-contact list; no WhatsApp messages will be sent',
        );
    }
    return {
        outcome,
        note: notes.length > 0 ? fitNote(notes.join('; ')) : null,
    };
}

// ----- Saving: what to write for each person in the file -----

export interface SaveRow {
    id: number;
    /** What the check said it would become. */
    checkedOutcome: ImportRowOutcome;
    note: string | null;
}

/** All the rows of the file that are about one email, first row first. */
export interface SaveGroup {
    email: string;
    lead: LeadDetails;
    extra: LeadExtra;
    rows: SaveRow[];
}

export type GroupPlan =
    | { action: 'create'; group: SaveGroup }
    | {
          action: 'update';
          group: SaveGroup;
          leadId: number;
          changes: LeadChanges | null;
      }
    | { action: 'keep'; group: SaveGroup; leadId: number };

/** Adds a row to the group of its email, merging what the later row knows into the first. */
export function addToGroup(
    groups: Map<string, SaveGroup>,
    row: SaveRow,
    lead: LeadDetails,
    extra: LeadExtra,
): void {
    const group = groups.get(lead.email);
    if (!group) {
        groups.set(lead.email, { email: lead.email, lead, extra, rows: [row] });
        return;
    }
    const merged = fillBlanks(group, { lead, extra });
    group.lead = merged.lead;
    group.extra = merged.extra;
    group.rows.push(row);
}

/** What to do for an email, given the lead that has it now, if any. */
export function planGroup(
    group: SaveGroup,
    existing: (StoredLeadDetails & { id: number }) | undefined,
    inActiveRun: boolean,
): GroupPlan {
    if (!existing) return { action: 'create', group };
    if (inActiveRun) return { action: 'keep', group, leadId: existing.id };
    return {
        action: 'update',
        group,
        leadId: existing.id,
        changes: leadChanges(existing, group.lead, group.extra),
    };
}

export interface RowResult {
    rowId: number;
    outcome: ImportRowOutcome;
    /** Set only when what happened differs from what the check said. */
    note?: string;
}

/** The final outcome of each row of a group: the first row carries the result, the others were merged into it. */
export function rowResults(plan: GroupPlan): RowResult[] {
    const outcome =
        plan.action === 'create'
            ? ImportRowOutcome.NEW
            : plan.action === 'update'
              ? ImportRowOutcome.UPDATE
              : ImportRowOutcome.IN_ACTIVE_RUN;

    return plan.group.rows.map((row, index) => {
        const final = index === 0 ? outcome : ImportRowOutcome.DUPLICATE;
        const changed = final !== row.checkedOutcome;
        return {
            rowId: row.id,
            outcome: final,
            ...(changed && {
                note: fitNote(
                    [
                        row.note,
                        'The result changed after the check, because the lead list changed in between',
                    ]
                        .filter(Boolean)
                        .join('; '),
                ),
            }),
        };
    });
}
