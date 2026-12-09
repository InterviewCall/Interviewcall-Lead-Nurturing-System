import { IMPORT_TARGETS } from '@app/contracts';
import { ImportRowOutcome, ImportStatus } from '@app/prisma';
import { z } from 'zod';
import { pageOf, paginationShape } from '../common/pagination.js';

const columnSchema = z
    .object({
        header: z.string().min(1).max(100),
        target: z.enum(IMPORT_TARGETS),
    })
    .strict();

export const uploadImportSchema = z
    .object({
        sourceId: z.coerce
            .number()
            .int()
            .positive()
            .describe('Where these leads came from (GET /lead-sources)'),
    })
    .strict();

export const validateImportSchema = z
    .object({
        mapping: z
            .array(columnSchema)
            .max(50)
            .optional()
            .describe(
                'Every column of the file and where it goes. Leave it out to use the current mapping.',
            ),
    })
    .strict();

export const listImportsQuerySchema = z.object({ ...paginationShape }).strict();

export const listImportRowsQuerySchema = z
    .object({
        ...paginationShape,
        outcome: z.enum(ImportRowOutcome).optional(),
        withNotes: z
            .enum(['true', 'false'])
            .optional()
            .transform((value) => value === 'true')
            .describe(
                'Only rows that carry a note: a rejection reason or a warning',
            ),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });
const count = z.number().int();

export const importSummaryResponseSchema = z.object({
    total: count,
    new: count,
    update: count,
    duplicate: count,
    inActiveRun: count,
    rejected: count,
    withoutPhone: count,
    emailBlocked: count,
    whatsappBlocked: count,
});

export const importResponseSchema = z.object({
    id: z.number().int(),
    fileName: z.string(),
    status: z
        .enum(ImportStatus)
        .describe(
            'UPLOADED: map the columns. VALIDATING: the worker is checking. READY: look at the counts, then confirm. CONFIRMING: the worker is saving. CONFIRMED: done. FAILED: see error.',
        ),
    source: z.object({ id: z.number().int(), name: z.string() }),
    uploadedBy: z.object({ id: z.number().int(), fullName: z.string() }),
    rowCount: count,
    mapping: z.array(columnSchema),
    missingRequired: z
        .array(z.string())
        .describe(
            'Required fields that no column is mapped to; fix before validating',
        ),
    summary: importSummaryResponseSchema.nullable(),
    error: z.string().nullable(),
    createdAt: dateTime,
    confirmedAt: dateTime.nullable(),
    preview: z
        .array(
            z.object({
                rowNumber: count,
                raw: z.record(z.string(), z.string()),
            }),
        )
        .optional()
        .describe(
            'The first rows as the file had them, to help choose the mapping',
        ),
});

export const importPageResponseSchema = pageOf(importResponseSchema);

export const importRowResponseSchema = z.object({
    rowNumber: count,
    outcome: z.enum(ImportRowOutcome),
    note: z.string().nullable(),
    raw: z.record(z.string(), z.string()),
    leadId: z.number().int().nullable(),
});

export const importRowPageResponseSchema = pageOf(importRowResponseSchema);
