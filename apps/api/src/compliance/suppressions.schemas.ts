import { Channel, SuppressionReason } from '@app/prisma';
import { z } from 'zod';
import { pageOf, paginationShape } from '../common/pagination.js';

export const listSuppressionsQuerySchema = z
    .object({
        ...paginationShape,
        q: z
            .string()
            .trim()
            .max(100)
            .optional()
            .describe('Matches the address or the note'),
        reason: z.enum(SuppressionReason).optional(),
        channel: z.enum(Channel).optional(),
    })
    .strict();

export const addSuppressionSchema = z
    .object({
        channel: z.enum(Channel),
        address: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .describe('An email address, or a phone number in any format'),
        reason: z
            .enum(['UNSUBSCRIBED', 'MANUAL'])
            .default('UNSUBSCRIBED')
            .describe(
                'UNSUBSCRIBED: they asked us to stop, so every run they are in stops and neither channel is used again. MANUAL: only this channel is blocked.',
            ),
        note: z.string().trim().max(500).nullish(),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

export const suppressionResponseSchema = z.object({
    id: z.number().int(),
    channel: z.enum(Channel),
    address: z.string(),
    reason: z.enum(SuppressionReason),
    note: z.string().nullable(),
    createdAt: dateTime,
    createdBy: z
        .object({ id: z.number().int(), fullName: z.string() })
        .nullable(),
    lead: z
        .object({ id: z.number().int(), fullName: z.string() })
        .nullable(),
});

export const suppressionPageResponseSchema = pageOf(suppressionResponseSchema);

export const addSuppressionResponseSchema = z.object({
    entry: suppressionResponseSchema,
    added: z.boolean(),
    stoppedEnrollments: z.number().int(),
    cancelledMessages: z.number().int(),
});
