import { Injectable, Logger } from '@nestjs/common';
import { emptySummary, parseImportRow } from '@app/common';
import { Channel, ImportStatus } from '@app/prisma';
import { blockedAddresses } from './import-blocking.js';
import { judgeRow, type CheckContext, type RowVerdict } from './import-plan.js';
import { ImportRepository } from './import.repository.js';

/** Rows are looked up and written this many at a time. */
export const CHECK_CHUNK = 500;

/**
 * Checks every row of an upload against the lead rules and the people already in the system, and records
 * what each row would become. It saves no lead: that waits for a person to look at the counts and confirm.
 */
@Injectable()
export class ImportCheckService {
    private readonly logger = new Logger(ImportCheckService.name);

    constructor(private readonly imports: ImportRepository) {}

    /** Safe to run again for the same batch: it judges every row afresh. */
    async run(batchId: number): Promise<void> {
        const batch = await this.imports.findBatch(batchId);
        if (!batch || batch.status !== ImportStatus.VALIDATING) {
            this.logger.warn(
                `Import ${batchId} is ${batch?.status ?? 'missing'}, so it is not checked`,
            );
            return;
        }

        const summary = emptySummary(await this.imports.countRows(batchId));
        const firstRowOfEmail: CheckContext['firstRowOfEmail'] = new Map();

        let after = 0;
        for (;;) {
            const rows = await this.imports.rowsAfter(
                batchId,
                after,
                CHECK_CHUNK,
            );
            if (rows.length === 0) break;
            after = rows[rows.length - 1]!.rowNumber;

            const parsed = rows.map((row) => ({
                row,
                result: parseImportRow(row.raw, batch.mapping),
            }));
            const emails = parsed.flatMap(({ result }) =>
                result.ok ? [result.lead.email] : [],
            );
            const existing = await this.imports.leadsByEmail(emails);
            // A lead keeps the phone it has when the file has none, so those numbers are looked up too.
            const phones = [
                ...parsed.flatMap(({ result }) =>
                    result.ok && result.lead.phone ? [result.lead.phone] : [],
                ),
                ...[...existing.values()].flatMap((lead) =>
                    lead.phone ? [lead.phone] : [],
                ),
            ];
            // Each person with the number they would be sent to: their own, or the one the lead already has.
            const people = parsed.flatMap(({ result }) =>
                result.ok
                    ? [
                          {
                              email: result.lead.email,
                              phone:
                                  result.lead.phone ??
                                  existing.get(result.lead.email)?.phone ??
                                  null,
                          },
                      ]
                    : [],
            );
            const blocked = blockedAddresses(
                people,
                await this.imports.suppressionEntries(Channel.EMAIL, emails),
                await this.imports.suppressionEntries(
                    Channel.WHATSAPP,
                    phones,
                ),
            );
            const context: CheckContext = {
                firstRowOfEmail,
                existing,
                withActiveRun: await this.imports.withActiveRun(
                    [...existing.values()].map((lead) => lead.id),
                ),
                blockedEmails: blocked.emails,
                blockedPhones: blocked.phones,
            };

            const verdicts = new Map<string, { ids: number[] } & RowVerdict>();
            for (const { row, result } of parsed) {
                const verdict = judgeRow(
                    row.rowNumber,
                    result,
                    context,
                    summary,
                );
                const key = `${verdict.outcome}\u0000${verdict.note ?? ''}`;
                const group = verdicts.get(key);
                if (group) group.ids.push(row.id);
                else verdicts.set(key, { ids: [row.id], ...verdict });
            }
            await this.imports.saveVerdicts([...verdicts.values()]);
        }

        await this.imports.finishCheck(batchId, summary);
        this.logger.log(
            `Import ${batchId} checked: ${summary.new} new, ${summary.update} to update, ${summary.duplicate} duplicate, ${summary.inActiveRun} in a run, ${summary.rejected} rejected`,
        );
    }
}
