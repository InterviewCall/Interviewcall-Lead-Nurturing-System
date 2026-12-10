import { z } from 'zod';
import { pageOf, paginationShape } from '../common/pagination.js';

const day = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-09')
    .describe('A calendar day in India (IST), as YYYY-MM-DD');

export const auditFilterShape = {
    action: z.string().trim().min(1).max(60).optional(),
    entity: z.string().trim().min(1).max(40).optional(),
    userId: z.coerce.number().int().positive().optional(),
    q: z
        .string()
        .trim()
        .max(100)
        .optional()
        .describe('Matches the action, the record id, or the person'),
    from: day.optional().describe('From the start of this day, India time'),
    to: day.optional().describe('Up to and including this day, India time'),
};

export const listAuditQuerySchema = z
    .object({ ...paginationShape, ...auditFilterShape })
    .strict();

export const exportAuditQuerySchema = z.object(auditFilterShape).strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

export const auditRowSchema = z.object({
    id: z.number().int(),
    createdAt: dateTime,
    action: z.string(),
    entity: z.string(),
    entityId: z.string().nullable(),
    detail: z.unknown().nullable(),
    ip: z.string().nullable(),
    user: z
        .object({
            id: z.number().int(),
            fullName: z.string(),
            email: z.string(),
        })
        .nullable(),
});

export const auditPageResponseSchema = pageOf(auditRowSchema);

export const auditOptionsResponseSchema = z.object({
    actions: z.array(z.string()),
    entities: z.array(z.string()),
});
