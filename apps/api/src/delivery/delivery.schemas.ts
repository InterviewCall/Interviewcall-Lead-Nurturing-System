import { z } from 'zod';

export const deliverySummaryQuerySchema = z
    .object({
        days: z.coerce
            .number()
            .int()
            .min(1)
            .max(365)
            .optional()
            .describe('Messages due in the last this many days, today included, counted in India time. Leave out for all time.'),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

const counts = z.object({
    sent: z
        .number()
        .int()
        .describe('Handed to the provider: sent, delivered, bounced or complained'),
    delivered: z.number().int(),
    opened: z.number().int(),
    clicked: z.number().int(),
    bounced: z.number().int(),
    complained: z.number().int(),
    failed: z.number().int().describe('Could not be sent, or the provider reported a failure'),
    unknown: z
        .number()
        .int()
        .describe('May or may not have gone out; never resent automatically'),
    waiting: z
        .number()
        .int()
        .describe('Scheduled or queued, not yet sent'),
});

export const deliverySummaryResponseSchema = z.object({
    days: z.number().int().nullable(),
    since: dateTime.nullable(),
    channels: z.object({ EMAIL: counts, WHATSAPP: counts }),
});
