import type {
    LeadDetails,
    ParsedImportRow,
    StoredLeadDetails,
} from '@app/common';
import { emptySummary } from '@app/common';
import { ImportRowOutcome } from '@app/prisma';
import {
    addToGroup,
    judgeRow,
    planGroup,
    rowResults,
    type CheckContext,
    type SaveGroup,
} from './import-plan.js';

const lead = (overrides: Partial<LeadDetails> = {}): LeadDetails => ({
    fullName: 'Asha Rao',
    email: 'asha@example.com',
    phone: '+919876543210',
    company: null,
    ctc: null,
    graduationYear: null,
    domain: null,
    ...overrides,
});
const good = (
    overrides: Partial<LeadDetails> = {},
    warnings: string[] = [],
): ParsedImportRow => ({
    ok: true,
    lead: lead(overrides),
    extra: {},
    warnings,
});
const context = (overrides: Partial<CheckContext> = {}): CheckContext => ({
    firstRowOfEmail: new Map(),
    existing: new Map(),
    withActiveRun: new Set(),
    blockedEmails: new Set(),
    blockedPhones: new Set(),
    ...overrides,
});

describe('judgeRow', () => {
    it('rejects a bad row and gives the reason', () => {
        const summary = emptySummary(1);
        const verdict = judgeRow(
            2,
            { ok: false, reason: 'Email is missing' },
            context(),
            summary,
        );
        expect(verdict).toEqual({
            outcome: ImportRowOutcome.REJECTED,
            note: 'Email is missing',
        });
        expect(summary.rejected).toBe(1);
    });

    it('calls an email nobody has NEW, and one a lead has UPDATE', () => {
        const summary = emptySummary(2);
        const ctx = context({
            existing: new Map([['old@example.com', { id: 7, phone: null }]]),
        });
        expect(judgeRow(2, good(), ctx, summary).outcome).toBe(
            ImportRowOutcome.NEW,
        );
        expect(
            judgeRow(3, good({ email: 'old@example.com' }), ctx, summary)
                .outcome,
        ).toBe(ImportRowOutcome.UPDATE);
        expect(summary).toMatchObject({ new: 1, update: 1 });
    });

    it('merges a second row with the same email into the first', () => {
        const summary = emptySummary(2);
        const ctx = context();
        judgeRow(2, good(), ctx, summary);
        const verdict = judgeRow(5, good(), ctx, summary);
        expect(verdict.outcome).toBe(ImportRowOutcome.DUPLICATE);
        expect(verdict.note).toBe('Same email as row 2; merged into that lead');
        expect(summary).toMatchObject({ new: 1, duplicate: 1 });
    });

    it('leaves a lead that is in a run alone', () => {
        const summary = emptySummary(1);
        const ctx = context({
            existing: new Map([['asha@example.com', { id: 7, phone: null }]]),
            withActiveRun: new Set([7]),
        });
        const verdict = judgeRow(2, good(), ctx, summary);
        expect(verdict.outcome).toBe(ImportRowOutcome.IN_ACTIVE_RUN);
        expect(verdict.note).toMatch(/not enrolled again/);
        expect(summary).toMatchObject({ inActiveRun: 1, new: 0, update: 0 });
    });

    it('counts leads without a phone, and notes the warnings of the row', () => {
        const summary = emptySummary(1);
        const verdict = judgeRow(
            2,
            good({ phone: null }, [
                'Phone number is not a usable mobile number, so WhatsApp will be skipped',
            ]),
            context(),
            summary,
        );
        expect(summary.withoutPhone).toBe(1);
        expect(verdict.outcome).toBe(ImportRowOutcome.NEW);
        expect(verdict.note).toMatch(/WhatsApp will be skipped/);
    });

    it('imports a lead whose address is on the do-not-contact list, and says which channel is blocked', () => {
        const summary = emptySummary(1);
        const ctx = context({
            blockedEmails: new Set(['asha@example.com']),
            blockedPhones: new Set(['+919876543210']),
        });
        const verdict = judgeRow(2, good(), ctx, summary);
        expect(verdict.outcome).toBe(ImportRowOutcome.NEW);
        expect(verdict.note).toMatch(/Email is on the do-not-contact list/);
        expect(verdict.note).toMatch(/Phone is on the do-not-contact list/);
        expect(summary).toMatchObject({ emailBlocked: 1, whatsappBlocked: 1 });
    });

    it('does not count a lead as without a phone when it already has one', () => {
        const summary = emptySummary(2);
        const ctx = context({
            existing: new Map([
                ['old@example.com', { id: 7, phone: '+919876543210' }],
            ]),
        });
        judgeRow(
            2,
            good({ email: 'old@example.com', phone: null }),
            ctx,
            summary,
        );
        expect(summary.withoutPhone).toBe(0);
        judgeRow(3, good({ phone: null }), ctx, summary);
        expect(summary.withoutPhone).toBe(1);
    });

    it('checks the do-not-contact list against the phone a lead already has', () => {
        const summary = emptySummary(1);
        const ctx = context({
            existing: new Map([
                ['asha@example.com', { id: 7, phone: '+919876543210' }],
            ]),
            blockedPhones: new Set(['+919876543210']),
        });
        judgeRow(2, good({ phone: null }), ctx, summary);
        expect(summary.whatsappBlocked).toBe(1);
    });

    it('has no note for a clean row', () => {
        expect(judgeRow(2, good(), context(), emptySummary(1)).note).toBeNull();
    });
});

const rowRef = (
    id: number,
    outcome: ImportRowOutcome = ImportRowOutcome.NEW,
    note: string | null = null,
) => ({
    id,
    checkedOutcome: outcome,
    note,
});
const stored = (
    overrides: Partial<StoredLeadDetails> = {},
): StoredLeadDetails & { id: number } => ({
    id: 7,
    ...lead(),
    extra: null,
    ...overrides,
});

describe('addToGroup', () => {
    it('merges rows of one email, first row first', () => {
        const groups = new Map<string, SaveGroup>();
        addToGroup(groups, rowRef(1), lead({ company: 'First' }), { A: '1' });
        addToGroup(
            groups,
            rowRef(2, ImportRowOutcome.DUPLICATE),
            lead({ company: 'Second', ctc: '9 LPA' }),
            { B: '2' },
        );
        const [group] = [...groups.values()];
        expect(groups.size).toBe(1);
        expect(group?.rows.map((row) => row.id)).toEqual([1, 2]);
        expect(group?.lead).toMatchObject({ company: 'First', ctc: '9 LPA' });
        expect(group?.extra).toEqual({ A: '1', B: '2' });
    });
});

describe('planGroup and rowResults', () => {
    const group = (): SaveGroup => ({
        email: 'asha@example.com',
        lead: lead({ company: 'Acme' }),
        extra: {},
        rows: [rowRef(1), rowRef(2, ImportRowOutcome.DUPLICATE)],
    });

    it('creates a lead nobody has; the first row is NEW and the rest are merged', () => {
        const plan = planGroup(group(), undefined, false);
        expect(plan.action).toBe('create');
        expect(rowResults(plan)).toEqual([
            { rowId: 1, outcome: ImportRowOutcome.NEW },
            { rowId: 2, outcome: ImportRowOutcome.DUPLICATE },
        ]);
    });

    it('updates an existing lead with only what changed', () => {
        const plan = planGroup(group(), stored(), false);
        expect(plan).toMatchObject({
            action: 'update',
            leadId: 7,
            changes: { company: 'Acme' },
        });
    });

    it('updates nothing when the upload adds nothing', () => {
        const plan = planGroup(group(), stored({ company: 'Acme' }), false);
        expect(plan).toMatchObject({ action: 'update', changes: null });
    });

    it('keeps a lead that is in a run as it is', () => {
        const plan = planGroup(group(), stored(), true);
        expect(plan.action).toBe('keep');
        expect(rowResults(plan)[0]?.outcome).toBe(
            ImportRowOutcome.IN_ACTIVE_RUN,
        );
    });

    it('says so when the result differs from what the check promised', () => {
        // Checked as NEW, but by the time of saving someone had added the same email.
        const plan = planGroup(group(), stored(), false);
        const [first, second] = rowResults(plan);
        expect(first).toMatchObject({ outcome: ImportRowOutcome.UPDATE });
        expect(first?.note).toMatch(/changed after the check/);
        expect(second).toEqual({
            rowId: 2,
            outcome: ImportRowOutcome.DUPLICATE,
        });
    });
});
