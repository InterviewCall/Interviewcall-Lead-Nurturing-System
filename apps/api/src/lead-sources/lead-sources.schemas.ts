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

export const leadSourceResponseSchema = z.object({
    id: z.number().int(),
    name: z.string(),
    footerText: z.string(),
    active: z.boolean(),
});
