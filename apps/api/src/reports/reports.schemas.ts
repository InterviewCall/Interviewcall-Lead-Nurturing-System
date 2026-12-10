import { Channel, StopReason, SuppressionReason } from '@app/prisma';
import { z } from 'zod';

export const reportQuerySchema = z
    .object({
        days: z.coerce
            .number()
            .int()
            .min(1)
            .max(90)
            .default(7)
            .describe('Whole days in India time, today included'),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

const dayCounts = z.object({
    sent: z.number().int(),
    delivered: z.number().int(),
    opened: z.number().int(),
    clicked: z.number().int(),
    bounced: z.number().int(),
    complained: z.number().int(),
    failed: z.number().int(),
});

const channelCounts = dayCounts.extend({
    unknown: z.number().int(),
    waiting: z.number().int(),
});

export const reportSummaryResponseSchema = z.object({
    days: z.number().int(),
    since: dateTime,
    channels: z.object({
        [Channel.EMAIL]: channelCounts,
        [Channel.WHATSAPP]: channelCounts,
    }),
    daily: z.array(
        z.object({
            date: z.string(),
            [Channel.EMAIL]: dayCounts,
            [Channel.WHATSAPP]: dayCounts,
        }),
    ),
    runs: z.array(
        dayCounts.extend({
            id: z.number().int(),
            name: z.string(),
            status: z.string(),
            leads: z.number().int(),
        }),
    ),
    stops: z.array(
        z.object({ reason: z.enum(StopReason), count: z.number().int() }),
    ),
    suppressions: z.array(
        z.object({
            reason: z.enum(SuppressionReason),
            count: z.number().int(),
        }),
    ),
});
