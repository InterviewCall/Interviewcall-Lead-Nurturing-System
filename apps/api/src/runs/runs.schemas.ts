import { MAX_TEST_DAY_MINUTES, MIN_TEST_DAY_MINUTES } from '@app/scheduling';
import { RunStatus } from '@app/prisma';
import { z } from 'zod';
import { pageOf, paginationShape } from '../common/pagination.js';

/** The most leads one run takes: the same as the most rows one upload takes. */
export const MAX_RUN_LEADS = 10_000;

const dateTime = z.string().meta({ format: 'date-time' });

const id = () => z.number().int().positive();

const runChoices = {
    sequenceId: id()
        .optional()
        .describe('Defaults to the newest active sequence'),
    senderProfileId: id()
        .optional()
        .describe('Defaults to the first active sender profile'),
    importBatchId: id()
        .optional()
        .describe('A confirmed upload: its leads go into the run'),
    leadIds: z
        .array(id())
        .min(1)
        .max(MAX_RUN_LEADS)
        .optional()
        .describe('Leads picked one by one. Use this or importBatchId.'),
    startAt: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
            'When Day 0 goes out. Defaults to now. Outside the send window it waits for the next morning.',
        ),
    dryRun: z
        .boolean()
        .default(false)
        .describe('Record what would be sent without calling a provider'),
    dayMinutes: z
        .number()
        .int()
        .min(MIN_TEST_DAY_MINUTES)
        .max(MAX_TEST_DAY_MINUTES)
        .nullish()
        .describe(
            'Test clock: one sequence day lasts this many minutes. Not available in production.',
        ),
};

/** Exactly one way of saying who is in the run. */
const oneWayToPickLeads = (value: {
    importBatchId?: number | undefined;
    leadIds?: number[] | undefined;
}) => (value.importBatchId === undefined) !== (value.leadIds === undefined);
const pickLeadsMessage = {
    message: 'Give either importBatchId or leadIds',
    path: ['importBatchId'],
};

export const previewRunSchema = z
    .object(runChoices)
    .strict()
    .refine(oneWayToPickLeads, pickLeadsMessage);

export const createRunSchema = z
    .object({ name: z.string().trim().min(1).max(150), ...runChoices })
    .strict()
    .refine(oneWayToPickLeads, pickLeadsMessage);

export const listRunsQuerySchema = z
    .object({
        ...paginationShape,
        status: z.enum(RunStatus).optional(),
    })
    .strict();

export const listRunLeadsQuerySchema = z
    .object({
        ...paginationShape,
        status: z.enum(['ACTIVE', 'COMPLETED', 'STOPPED']).optional(),
        q: z.string().trim().max(100).optional(),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const statusCounts = z
    .record(z.string(), z.number().int())
    .describe('Messages by status');

const runSummary = z.object({
    id: z.number().int(),
    name: z.string(),
    status: z.enum(RunStatus),
    startAt: dateTime,
    dryRun: z.boolean(),
    dayMinutes: z.number().int().nullable(),
    importBatchId: z.number().int().nullable(),
    sequence: z.object({
        id: z.number().int(),
        key: z.string(),
        version: z.number().int(),
        name: z.string(),
    }),
    senderProfile: z.object({ id: z.number().int(), name: z.string() }),
    createdBy: z.object({ id: z.number().int(), fullName: z.string() }),
    pausedAt: dateTime.nullable(),
    completedAt: dateTime.nullable(),
    cancelledAt: dateTime.nullable(),
    createdAt: dateTime,
    leads: z.object({
        total: z.number().int(),
        active: z.number().int(),
        completed: z.number().int(),
        stopped: z.number().int(),
    }),
    messages: statusCounts,
    engagement: z.object({
        opened: z.number().int(),
        clicked: z.number().int(),
    }),
});

export const runResponseSchema = runSummary;
export const runPageResponseSchema = pageOf(runSummary);

export const runDetailResponseSchema = runSummary.extend({
    days: z.array(
        z.object({
            day: z.number().int(),
            channel: z.enum(['EMAIL', 'WHATSAPP']),
            templateKey: z.string(),
            firstDueAt: dateTime.nullable(),
            lastDueAt: dateTime.nullable(),
            counts: statusCounts,
            opened: z.number().int(),
        }),
    ),
});

export const runPlanResponseSchema = z.object({
    sequence: z.object({ id: z.number().int(), name: z.string() }),
    senderProfile: z.object({ id: z.number().int(), name: z.string() }),
    requested: z.number().int().describe('Leads asked for'),
    enrolled: z.number().int().describe('Leads that would go into the run'),
    skipped: z.object({
        alreadyInRun: z
            .number()
            .int()
            .describe('Already in a run of this sequence'),
        unreachable: z
            .number()
            .int()
            .describe(
                'Nothing could be sent: blocked on the channels they have',
            ),
        notFound: z.number().int(),
    }),
    channels: z.object({
        withoutPhone: z
            .number()
            .int()
            .describe('Enrolled, but their WhatsApp days are skipped'),
        emailBlocked: z.number().int(),
        whatsappBlocked: z.number().int(),
    }),
    messages: z.object({
        total: z.number().int(),
        byDay: z.array(
            z.object({
                day: z.number().int(),
                channel: z.enum(['EMAIL', 'WHATSAPP']),
                count: z.number().int(),
                dueAt: dateTime,
            }),
        ),
    }),
    firstSendAt: dateTime.nullable(),
    lastSendAt: dateTime.nullable(),
    dryRun: z.boolean(),
    dayMinutes: z.number().int().nullable(),
});

export const createRunResponseSchema = z.object({
    run: runSummary,
    plan: runPlanResponseSchema,
});

export const runLeadPageResponseSchema = pageOf(
    z.object({
        enrollmentId: z.number().int(),
        status: z.enum(['ACTIVE', 'COMPLETED', 'STOPPED']),
        stopReason: z.string().nullable(),
        stoppedAt: dateTime.nullable(),
        lead: z.object({
            id: z.number().int(),
            fullName: z.string(),
            email: z.string(),
            phone: z.string().nullable(),
        }),
        messages: statusCounts,
        nextDueAt: dateTime.nullable(),
    }),
);

export const leadTimelineResponseSchema = z.array(
    z.object({
        enrollmentId: z.number().int(),
        status: z.enum(['ACTIVE', 'COMPLETED', 'STOPPED']),
        stopReason: z.string().nullable(),
        run: z.object({
            id: z.number().int(),
            name: z.string(),
            status: z.enum(RunStatus),
            dryRun: z.boolean(),
        }),
        messages: z.array(
            z.object({
                id: z.number().int(),
                day: z.number().int(),
                channel: z.enum(['EMAIL', 'WHATSAPP']),
                templateKey: z.string(),
                status: z.string(),
                dueAt: dateTime,
                sentAt: dateTime.nullable(),
                deliveredAt: dateTime.nullable(),
                delayedAt: dateTime.nullable(),
                openedAt: dateTime.nullable(),
                clickedAt: dateTime.nullable(),
                attempts: z.number().int(),
                lastError: z.string().nullable(),
                events: z.array(
                    z.object({
                        type: z.string(),
                        detail: z.string().nullable(),
                        occurredAt: dateTime,
                    }),
                ),
            }),
        ),
    }),
);

export const runOptionsResponseSchema = z.object({
    testClockAllowed: z.boolean(),
    minDayMinutes: z.number().int(),
    maxDayMinutes: z.number().int(),
    maxLeads: z.number().int(),
    sendWindow: z.object({
        startHour: z.number().int(),
        endHour: z.number().int(),
        sendHour: z.number().int(),
        timeZone: z.string(),
    }),
});

export const stopLeadResponseSchema = z.object({
    stopped: z.number().int().describe('Runs the lead was taken out of'),
    cancelledMessages: z.number().int(),
});
