import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Prisma, ImportRowOutcome, ImportStatus } from '@app/prisma';
import { readMapping, readRawRow, readSummary } from '@app/common';
import type { ImportMapping } from '@app/contracts';
import type {
    ImportRecord,
    ImportRowFilter,
    ImportRowRecord,
    NewImport,
    PreviewRow,
} from './types/import.types.js';

const importSelect = {
    id: true,
    fileName: true,
    status: true,
    mapping: true,
    summary: true,
    error: true,
    createdAt: true,
    confirmedAt: true,
    source: { select: { id: true, name: true } },
    uploadedBy: { select: { id: true, fullName: true } },
    _count: { select: { rows: true } },
} as const satisfies Prisma.ImportBatchSelect;

type ImportRow = Prisma.ImportBatchGetPayload<{ select: typeof importSelect }>;

const toRecord = ({
    _count,
    mapping,
    summary,
    ...row
}: ImportRow): ImportRecord => ({
    ...row,
    mapping: readMapping(mapping),
    summary: readSummary(summary),
    rowCount: _count.rows,
});

/** Rows go in this many to a statement. */
const INSERT_CHUNK = 500;

@Injectable()
export class ImportRepository {
    constructor(private readonly db: DatabaseService) {}

    /** The batch and all of its rows, or none of them. */
    async create(data: NewImport): Promise<ImportRecord> {
        const id = await this.db.$transaction(
            async (tx) => {
                const batch = await tx.importBatch.create({
                    data: {
                        fileName: data.fileName,
                        sourceId: data.sourceId,
                        uploadedById: data.uploadedById,
                        mapping: data.mapping,
                    },
                    select: { id: true },
                });
                for (let i = 0; i < data.rows.length; i += INSERT_CHUNK) {
                    await tx.importRow.createMany({
                        data: data.rows
                            .slice(i, i + INSERT_CHUNK)
                            .map((row) => ({
                                batchId: batch.id,
                                rowNumber: row.rowNumber,
                                raw: row.raw,
                            })),
                    });
                }
                return batch.id;
            },
            { timeout: 60_000, maxWait: 10_000 },
        );
        const created = await this.findById(id);
        if (!created)
            throw new Error('Import vanished while it was being created');
        return created;
    }

    async findById(id: number): Promise<ImportRecord | null> {
        const row = await this.db.importBatch.findUnique({
            where: { id },
            select: importSelect,
        });
        return row && toRecord(row);
    }

    async findPage(paging: {
        skip: number;
        take: number;
    }): Promise<{ items: ImportRecord[]; total: number }> {
        const [rows, total] = await this.db.$transaction([
            this.db.importBatch.findMany({
                select: importSelect,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                skip: paging.skip,
                take: paging.take,
            }),
            this.db.importBatch.count(),
        ]);
        return { items: rows.map(toRecord), total };
    }

    async preview(batchId: number, take: number): Promise<PreviewRow[]> {
        const rows = await this.db.importRow.findMany({
            where: { batchId },
            select: { rowNumber: true, raw: true },
            orderBy: { rowNumber: 'asc' },
            take,
        });
        return rows.map((row) => ({
            rowNumber: row.rowNumber,
            raw: readRawRow(row.raw),
        }));
    }

    async rowsPage(
        batchId: number,
        filter: ImportRowFilter,
        paging: { skip: number; take: number },
    ): Promise<{ items: ImportRowRecord[]; total: number }> {
        const where: Prisma.ImportRowWhereInput = {
            batchId,
            ...(filter.outcome && { outcome: filter.outcome }),
            ...(filter.withNotes && { note: { not: null } }),
        };
        const [rows, total] = await this.db.$transaction([
            this.db.importRow.findMany({
                where,
                select: {
                    rowNumber: true,
                    outcome: true,
                    note: true,
                    raw: true,
                    leadId: true,
                },
                orderBy: { rowNumber: 'asc' },
                skip: paging.skip,
                take: paging.take,
            }),
            this.db.importRow.count({ where }),
        ]);
        return {
            items: rows.map((row) => ({ ...row, raw: readRawRow(row.raw) })),
            total,
        };
    }

    /** Every rejected row, for the error file. Bounded by the upload limit. */
    async rejectedRows(batchId: number): Promise<ImportRowRecord[]> {
        const rows = await this.db.importRow.findMany({
            where: { batchId, outcome: ImportRowOutcome.REJECTED },
            select: {
                rowNumber: true,
                outcome: true,
                note: true,
                raw: true,
                leadId: true,
            },
            orderBy: { rowNumber: 'asc' },
        });
        return rows.map((row) => ({ ...row, raw: readRawRow(row.raw) }));
    }

    /**
     * Moves a batch to its next status only if it is still in one of the statuses it may move from, so two
     * people pressing the same button cannot both start the work. Returns false when someone else got there first.
     */
    async claim(
        id: number,
        from: ImportStatus[],
        to: ImportStatus,
        extra: { mapping?: ImportMapping } = {},
    ): Promise<boolean> {
        const result = await this.db.importBatch.updateMany({
            where: { id, status: { in: from } },
            data: {
                status: to,
                error: null,
                ...(extra.mapping && { mapping: extra.mapping }),
                ...(to === ImportStatus.VALIDATING && {
                    summary: Prisma.DbNull,
                }),
            },
        });
        return result.count === 1;
    }

    /** The queue could not take the job, so the person can try again. */
    async markFailed(id: number, error: string): Promise<void> {
        await this.db.importBatch.update({
            where: { id },
            data: { status: ImportStatus.FAILED, error },
        });
    }
}
