import { Channel, MessageStatus } from '@app/prisma';
import { z } from 'zod';
import { pageOf, paginationShape } from '../common/pagination.js';
import { LISTED_STATUSES } from './types/message.types.js';

/** The most one request retries, whichever way the messages are picked. */
export const MAX_RETRY = 5_000;

const filterShape = {
    status: z.enum(LISTED_STATUSES).default('FAILED'),
    channel: z.enum(Channel).optional(),
    runId: z.coerce.number().int().positive().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    q: z
        .string()
        .trim()
        .max(100)
        .optional()
        .describe('Matches the error text, or the lead name, email or phone'),
};

export const listMessagesQuerySchema = z
    .object({ ...paginationShape, ...filterShape })
    .strict();

export const reasonsQuerySchema = z
    .object({
        status: z.enum(LISTED_STATUSES).default('FAILED'),
        channel: z.enum(Channel).optional(),
        runId: z.coerce.number().int().positive().optional(),
    })
    .strict();

export const retrySchema = z
    .object({
        ids: z
            .array(z.number().int().positive())
            .min(1)
            .max(MAX_RETRY)
            .optional()
            .describe('The messages to send again'),
        filter: z
            .object({
                status: z.enum(['FAILED', 'UNKNOWN']),
                channel: z.enum(Channel).optional(),
                runId: z.number().int().positive().optional(),
                reason: z.string().trim().min(1).max(500).optional(),
                q: z.string().trim().max(100).optional(),
            })
            .strict()
            .optional()
            .describe(
                `Or every message matching this list, up to ${MAX_RETRY}`,
            ),
        confirmUnknown: z
            .boolean()
            .default(false)
            .describe(
                'Messages whose outcome is unclear may already have reached the person. They are only sent again when this is true.',
            ),
    })
    .strict()
    .refine((value) => (value.ids === undefined) !== (value.filter === undefined), {
        message: 'Give either ids or filter',
        path: ['ids'],
    });

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

export const messageRowSchema = z.object({
    id: z.number().int(),
    status: z.enum(MessageStatus),
    channel: z.enum(Channel),
    day: z.number().int(),
    templateKey: z.string(),
    lastError: z.string().nullable(),
    attempts: z.number().int(),
    dueAt: dateTime,
    sentAt: dateTime.nullable(),
    updatedAt: dateTime,
    lead: z.object({
        id: z.number().int(),
        fullName: z.string(),
        email: z.string(),
        phone: z.string().nullable(),
    }),
    run: z.object({
        id: z.number().int(),
        name: z.string(),
        dryRun: z.boolean(),
    }),
    enrollment: z.object({
        id: z.number().int(),
        status: z.enum(['ACTIVE', 'COMPLETED', 'STOPPED']),
        stopReason: z.string().nullable(),
    }),
});

export const messagePageResponseSchema = pageOf(messageRowSchema);

export const reasonsResponseSchema = z.array(
    z.object({ reason: z.string(), count: z.number().int() }),
);

export const retryResponseSchema = z.object({
    retried: z.number().int(),
    skipped: z.array(
        z.object({ reason: z.string(), count: z.number().int() }),
    ),
});
