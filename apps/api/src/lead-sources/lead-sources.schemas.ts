import { z } from 'zod';

export const createLeadSourceSchema = z
    .object({
        name: z.string().trim().min(2).max(100),
        footerText: z
            .string()
            .trim()
            .min(10)
            .max(500)
            .describe(
                'The sentence under every email that says why the lead is getting it',
            ),
    })
    .strict();

export const updateLeadSourceSchema = z
    .object({
        name: z.string().trim().min(2).max(100).optional(),
        footerText: z
            .string()
            .trim()
            .min(10)
            .max(500)
            .optional()
            .describe(
                'Applies to every email sent from now on, including the ones already scheduled',
            ),
        active: z
            .boolean()
            .optional()
            .describe(
                'A source that is off cannot be chosen for new leads or uploads. Its leads stay as they are.',
            ),
    })
    .strict()
    .refine((body) => Object.keys(body).length > 0, {
        message: 'Send at least one field to change',
    });

export const leadSourceResponseSchema = z.object({
    id: z.number().int(),
    name: z.string(),
    footerText: z.string(),
    active: z.boolean(),
});
