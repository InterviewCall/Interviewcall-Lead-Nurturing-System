import { z } from 'zod';
import { pageOf, paginationShape } from '../common/pagination.js';
import { LEAD_RUN_STATUSES } from './types/lead.types.js';

// Generous caps only: what a value may contain is decided by the lead rules, which explain every problem at once.
const text = (max: number) => z.string().max(max);

export const createLeadSchema = z
    .object({
        fullName: text(500),
        email: text(500),
        phone: text(100)
            .nullish()
            .describe(
                'Required (the lead rules say so when it is missing). Any format; stored as +<country code><number>. A lead without a usable mobile number is refused.',
            ),
        company: text(500).nullish(),
        ctc: text(500).nullish(),
        graduationYear: z
            .union([text(20), z.number().int()])
            .nullish()
            .describe('A year from 1900 to 2099'),
        domain: text(500).nullish(),
        sourceId: z.number().int().positive(),
    })
    .strict();

/** Which leads to list: the same filters the list and its CSV export both take. */
export const leadFilterShape = {
    q: z
        .string()
        .trim()
        .max(100)
        .optional()
        .describe('Matches name, email, phone or company'),
    sourceId: z.coerce.number().int().positive().optional(),
    runStatus: z
        .enum(LEAD_RUN_STATUSES)
        .optional()
        .describe(
            'none: never in a run. active: in a run that is still going. completed or stopped: has been through such a run and is not in a running one now.',
        ),
};

export const updateLeadSchema = z
    .object({
        fullName: text(500).optional(),
        email: text(500).optional(),
        phone: text(100)
            .nullish()
            .describe(
                'Any format; stored as +<country code><number>. A phone number is required, so null or blank is refused.',
            ),
        company: text(500).nullish(),
        ctc: text(500).nullish(),
        graduationYear: z
            .union([text(20), z.number().int()])
            .nullish()
            .describe('A year from 1900 to 2099'),
        domain: text(500).nullish(),
        sourceId: z.number().int().positive().optional(),
    })
    .strict()
    .refine((body) => Object.keys(body).length > 0, {
        message: 'Send at least one field to change',
    });

export const listLeadsQuerySchema = z
    .object({
        ...paginationShape,
        ...leadFilterShape,
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

export const leadResponseSchema = z.object({
    id: z.number().int(),
    fullName: z.string(),
    email: z.string(),
    phone: z
        .string()
        .nullable()
        .describe(
            'E.164. New leads always have one; an older lead without one has its WhatsApp days skipped.',
        ),
    company: z.string().nullable(),
    ctc: z.string().nullable(),
    graduationYear: z.number().int().nullable(),
    domain: z.string().nullable(),
    source: z.object({ id: z.number().int(), name: z.string() }),
    extra: z.record(z.string(), z.string()).nullable(),
    activeRun: z.boolean().describe('In a run that is still going'),
    createdAt: dateTime,
    updatedAt: dateTime,
});

export const leadPageResponseSchema = pageOf(leadResponseSchema);

export const updateLeadResponseSchema = z.object({
    lead: leadResponseSchema,
    changed: z
        .array(z.string())
        .describe('The fields that changed. Empty when nothing did.'),
    warnings: z.array(z.string()),
    doNotContact: z.object({ email: z.boolean(), whatsapp: z.boolean() }),
});

export const createLeadResponseSchema = z.object({
    outcome: z
        .enum(['NEW', 'UPDATE', 'IN_ACTIVE_RUN'])
        .describe(
            'NEW: added. UPDATE: the email was already a lead, so its details were updated. IN_ACTIVE_RUN: already in a run, so nothing was changed.',
        ),
    lead: leadResponseSchema,
    warnings: z.array(z.string()),
    doNotContact: z.object({ email: z.boolean(), whatsapp: z.boolean() }),
});
