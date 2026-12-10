import { z } from 'zod';

const dateTime = z.string().meta({ format: 'date-time' });
const channel = z.enum(['EMAIL', 'WHATSAPP']);

export const previewTemplateSchema = z
    .object({
        firstName: z
            .string()
            .trim()
            .min(1)
            .max(100)
            .default('Asha')
            .describe('The name the sample greets'),
    })
    .strict();

export const testSendSchema = z
    .object({
        to: z
            .string()
            .trim()
            .min(3)
            .max(191)
            .describe(
                'An email address for an email template, a phone number for a WhatsApp one',
            ),
        firstName: z
            .string()
            .trim()
            .min(1)
            .max(100)
            .default('Test')
            .describe('The name the message greets'),
        senderProfileId: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('Email only. Defaults to the first active profile.'),
        leadSourceId: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
                'Email only. Whose "why you are receiving this" footer to show.',
            ),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

export const sequenceResponseSchema = z.object({
    id: z.number().int(),
    key: z.string(),
    version: z.number().int(),
    name: z.string(),
    linkUrl: z.string(),
    active: z.boolean(),
    steps: z.array(
        z.object({
            day: z.number().int(),
            channel,
            utmContent: z.string(),
            template: z.object({
                id: z.number().int(),
                key: z.string(),
                version: z.number().int(),
            }),
        }),
    ),
});
export const sequenceListResponseSchema = z.array(sequenceResponseSchema);

export const senderProfileResponseSchema = z.object({
    id: z.number().int(),
    name: z.string(),
    fromName: z.string(),
    fromEmail: z.string(),
    replyTo: z.string().nullable(),
    active: z.boolean(),
});
export const senderProfileListResponseSchema = z.array(
    senderProfileResponseSchema,
);

const templateBase = z.object({
    id: z.number().int(),
    key: z.string(),
    version: z.number().int(),
    channel,
    subject: z.string().nullable(),
    campaignName: z.string().nullable(),
    campaignParams: z.array(z.string()).nullable(),
    createdAt: dateTime,
    usedBy: z.array(
        z.object({
            sequenceId: z.number().int(),
            sequenceName: z.string(),
            day: z.number().int(),
        }),
    ),
});
export const templateListResponseSchema = z.array(templateBase);
export const templateResponseSchema = templateBase.extend({
    html: z.string().nullable(),
    text: z.string().nullable(),
});

export const templatePreviewResponseSchema = z.object({
    channel,
    subject: z.string().nullable(),
    html: z.string().nullable(),
    text: z.string().nullable(),
    campaignName: z.string().nullable(),
    params: z.array(z.string()).nullable(),
});

export const testSendResponseSchema = z.object({
    status: z
        .enum(['sent', 'queued'])
        .describe(
            'sent: the provider accepted it. queued: the worker has not got to it yet.',
        ),
    providerMessageId: z.string().nullable(),
});
