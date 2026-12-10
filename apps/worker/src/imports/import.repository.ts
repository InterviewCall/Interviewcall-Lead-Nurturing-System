import { Injectable } from '@nestjs/common';
import {
    asExtra,
    readMapping,
    readRawRow,
    readSummary,
    type StoredLeadDetails,
    type SuppressionEntry,
} from '@app/common';
import type {
    ImportMapping,
    ImportRawRow,
    ImportSummary,
} from '@app/contracts';
import { DatabaseService } from '@app/database';
import {
    EnrollmentStatus,
    ImportRowOutcome,
    ImportStatus,
    type Channel,
    type Prisma,
} from '@app/prisma';
import type { GroupPlan, RowResult } from './import-plan.js';
import { rowResults } from './import-plan.js';

export interface BatchToWork {
    id: number;
    status: ImportStatus;
    sourceId: number;
    mapping: ImportMapping;
    summary: ImportSummary | null;
}

export interface RowToWork {
    id: number;
    rowNumber: number;
    raw: ImportRawRow;
    outcome: ImportRowOutcome;
    note: string | null;
}

export type ExistingLead = StoredLeadDetails & { id: number };

const leadDetailsSelect = {
    id: true,
    fullName: true,
    email: true,
    phone: true,
    company: true,
    ctc: true,
    graduationYear: true,
    domain: true,
    extra: true,
} as const satisfies Prisma.LeadSelect;

@Injectable()
export class ImportRepository {
    constructor(private readonly db: DatabaseService) {}

    async findBatch(id: number): Promise<BatchToWork | null> {
        const batch = await this.db.importBatch.findUnique({
            where: { id },
            select: {
                id: true,
                status: true,
                sourceId: true,
                mapping: true,
                summary: true,
            },
        });
        return (
            batch && {
                ...batch,
                mapping: readMapping(batch.mapping),
                summary: readSummary(batch.summary),
            }
        );
    }

    async countRows(batchId: number): Promise<number> {
        return this.db.importRow.count({ where: { batchId } });
    }

    /** The next rows of a batch in file order, after the given row number. */
    async rowsAfter(
        batchId: number,
        afterRowNumber: number,
        take: number,
        where: Prisma.ImportRowWhereInput = {},
    ): Promise<RowToWork[]> {
        const rows = await this.db.importRow.findMany({
            where: { ...where, batchId, rowNumber: { gt: afterRowNumber } },
            select: {
                id: true,
                rowNumber: true,
                raw: true,
                outcome: true,
                note: true,
            },
            orderBy: { rowNumber: 'asc' },
            take,
        });
        return rows.map((row) => ({ ...row, raw: readRawRow(row.raw) }));
    }

    async leadsByEmail(emails: string[]): Promise<Map<string, ExistingLead>> {
        if (emails.length === 0) return new Map();
        const rows = await this.db.lead.findMany({
            where: { email: { in: emails } },
            select: leadDetailsSelect,
        });
        return new Map(
            rows.map((row) => [
                row.email,
                { ...row, extra: asExtra(row.extra) },
            ]),
        );
    }

    async withActiveRun(leadIds: number[]): Promise<Set<number>> {
        if (leadIds.length === 0) return new Set();
        const rows = await this.db.enrollment.findMany({
            where: { leadId: { in: leadIds }, status: EnrollmentStatus.ACTIVE },
            select: { leadId: true },
        });
        return new Set(rows.map((row) => row.leadId));
    }

    /** The do-not-contact entries for these addresses on one channel, grouped by address. */
    async suppressionEntries(
        channel: Channel,
        addresses: string[],
    ): Promise<Map<string, SuppressionEntry[]>> {
        const found = new Map<string, SuppressionEntry[]>();
        if (addresses.length === 0) return found;
        const rows = await this.db.suppression.findMany({
            where: { channel, address: { in: addresses } },
            select: { address: true, channel: true, reason: true },
        });
        for (const { address, ...entry } of rows) {
            const list = found.get(address);
            if (list) list.push(entry);
            else found.set(address, [entry]);
        }
        return found;
    }

    /** Rows that got the same verdict are written together. */
    async saveVerdicts(
        verdicts: {
            ids: number[];
            outcome: ImportRowOutcome;
            note: string | null;
        }[],
    ): Promise<void> {
        await this.db.$transaction(
            verdicts.map((verdict) =>
                this.db.importRow.updateMany({
                    where: { id: { in: verdict.ids } },
                    data: { outcome: verdict.outcome, note: verdict.note },
                }),
            ),
        );
    }

    async finishCheck(batchId: number, summary: ImportSummary): Promise<void> {
        await this.db.importBatch.update({
            where: { id: batchId },
            data: { status: ImportStatus.READY, summary, error: null },
        });
    }

    /**
     * Saves the leads of several emails and the result of each of their rows, all or nothing, so a crash
     * never leaves a lead saved while its rows still say it was not.
     */
    async applyPlans(sourceId: number, plans: GroupPlan[]): Promise<void> {
        await this.db.$transaction(
            async (tx) => {
                const creates = plans.filter(
                    (plan) => plan.action === 'create',
                );
                const createdIds = new Map<string, number>();
                if (creates.length > 0) {
                    await tx.lead.createMany({
                        data: creates.map(({ group }) => ({
                            ...group.lead,
                            sourceId,
                            extra:
                                Object.keys(group.extra).length > 0
                                    ? group.extra
                                    : undefined,
                        })),
                        // Someone may have added the same email since the lookup; theirs stays.
                        skipDuplicates: true,
                    });
                    const rows = await tx.lead.findMany({
                        where: {
                            email: {
                                in: creates.map(({ group }) => group.email),
                            },
                        },
                        select: { id: true, email: true },
                    });
                    for (const row of rows) createdIds.set(row.email, row.id);
                }

                for (const plan of plans) {
                    if (plan.action === 'update' && plan.changes) {
                        await tx.lead.update({
                            where: { id: plan.leadId },
                            data: plan.changes,
                        });
                    }
                    const leadId =
                        plan.action === 'create'
                            ? createdIds.get(plan.group.email)
                            : plan.leadId;
                    if (leadId === undefined) {
                        throw new Error(
                            `No lead found for row ${plan.group.rows[0]?.id}`,
                        );
                    }
                    for (const result of rowResults(plan)) {
                        await tx.importRow.update({
                            where: { id: result.rowId },
                            data: this.rowData(result, leadId),
                        });
                    }
                }
            },
            { timeout: 60_000, maxWait: 10_000 },
        );
    }

    private rowData(
        result: RowResult,
        leadId: number,
    ): Prisma.ImportRowUpdateInput {
        return {
            outcome: result.outcome,
            lead: { connect: { id: leadId } },
            ...(result.note !== undefined && { note: result.note }),
        };
    }

    /** Row counts by outcome as they stand in the database, whatever number of attempts it took to save. */
    async outcomeCounts(
        batchId: number,
    ): Promise<Record<ImportRowOutcome, number>> {
        const rows = await this.db.importRow.groupBy({
            by: ['outcome'],
            where: { batchId },
            _count: { _all: true },
        });
        const counts = Object.fromEntries(
            Object.values(ImportRowOutcome).map((outcome) => [outcome, 0]),
        ) as Record<ImportRowOutcome, number>;
        for (const row of rows) counts[row.outcome] = row._count._all;
        return counts;
    }

    async finishSave(batchId: number, summary: ImportSummary): Promise<void> {
        await this.db.importBatch.update({
            where: { id: batchId },
            data: {
                status: ImportStatus.CONFIRMED,
                confirmedAt: new Date(),
                summary,
                error: null,
            },
        });
    }

    async fail(batchId: number, error: string): Promise<void> {
        await this.db.importBatch.updateMany({
            where: {
                id: batchId,
                status: {
                    in: [ImportStatus.VALIDATING, ImportStatus.CONFIRMING],
                },
            },
            data: { status: ImportStatus.FAILED, error: error.slice(0, 500) },
        });
    }

    async audit(entry: {
        userId: number | null;
        action: string;
        batchId: number;
        detail: Prisma.InputJsonValue;
    }): Promise<void> {
        await this.db.auditLog.create({
            data: {
                userId: entry.userId,
                action: entry.action,
                entity: 'import',
                entityId: String(entry.batchId),
                detail: entry.detail,
            },
        });
    }
}
