import { Injectable, Logger } from '@nestjs/common';
import { emptySummary, parseImportRow } from '@app/common';
import { ImportRowOutcome, ImportStatus } from '@app/prisma';
import { addToGroup, planGroup, type SaveGroup } from './import-plan.js';
import { ImportRepository } from './import.repository.js';

/** Rows are read this many at a time. */
const READ_CHUNK = 1_000;
/** People are saved this many to a transaction. */
export const SAVE_CHUNK = 100;

/**
 * Saves the leads of a confirmed upload. It looks at the lead list again, because it may have changed since
 * the check: someone may have added one of these people, or put one into a run.
 */
@Injectable()
export class ImportSaveService {
    private readonly logger = new Logger(ImportSaveService.name);

    constructor(private readonly imports: ImportRepository) {}

    /**
     * Safe to run again after a crash. A person's leads and rows are saved together, and a row that already
     * points at a lead is left out, so the second run only does what the first did not finish.
     */
    async run(batchId: number, confirmedById: number): Promise<void> {
        const batch = await this.imports.findBatch(batchId);
        if (!batch || batch.status !== ImportStatus.CONFIRMING) {
            this.logger.warn(
                `Import ${batchId} is ${batch?.status ?? 'missing'}, so it is not saved`,
            );
            return;
        }

        // Pass 1: gather the rows of each email, so that a person who is in the file twice becomes one lead.
        const groups = new Map<string, SaveGroup>();
        let after = 0;
        for (;;) {
            const rows = await this.imports.rowsAfter(
                batchId,
                after,
                READ_CHUNK,
                {
                    outcome: { not: ImportRowOutcome.REJECTED },
                    leadId: null,
                },
            );
            if (rows.length === 0) break;
            after = rows[rows.length - 1]!.rowNumber;

            for (const row of rows) {
                const parsed = parseImportRow(row.raw, batch.mapping);
                // Rejected rows are filtered out above, and the same rules gave the same answer then.
                if (!parsed.ok) continue;
                addToGroup(
                    groups,
                    { id: row.id, checkedOutcome: row.outcome, note: row.note },
                    parsed.lead,
                    parsed.extra,
                );
            }
        }

        // Pass 2: save them a few at a time.
        const all = [...groups.values()];
        for (let i = 0; i < all.length; i += SAVE_CHUNK) {
            const chunk = all.slice(i, i + SAVE_CHUNK);
            const existing = await this.imports.leadsByEmail(
                chunk.map((group) => group.email),
            );
            const inRun = await this.imports.withActiveRun(
                [...existing.values()].map((lead) => lead.id),
            );
            await this.imports.applyPlans(
                batch.sourceId,
                chunk.map((group) => {
                    const lead = existing.get(group.email);
                    return planGroup(
                        group,
                        lead,
                        lead ? inRun.has(lead.id) : false,
                    );
                }),
            );
        }

        // The counts come from the rows themselves, so they are right however many attempts it took.
        const counts = await this.imports.outcomeCounts(batchId);
        const summary = {
            ...(batch.summary ??
                emptySummary(await this.imports.countRows(batchId))),
            new: counts.NEW,
            update: counts.UPDATE,
            duplicate: counts.DUPLICATE,
            inActiveRun: counts.IN_ACTIVE_RUN,
            rejected: counts.REJECTED,
        };
        await this.imports.finishSave(batchId, summary);
        await this.imports.audit({
            userId: confirmedById,
            action: 'import.saved',
            batchId,
            detail: summary,
        });
        this.logger.log(
            `Import ${batchId} saved: ${summary.new} new, ${summary.update} updated, ${summary.duplicate} merged, ${summary.inActiveRun} left in their run`,
        );
    }
}
