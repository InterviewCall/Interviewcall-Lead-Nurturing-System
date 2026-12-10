import type { JobsOptions } from 'bullmq';

/** One name per kind of work. BullMQ queue names can't contain ":". */
export const QUEUES = {
    /** Check an uploaded CSV row by row, then save its leads once a person confirms. */
    import: 'import',
    /** Pick up due messages. */
    dispatch: 'dispatch',
    sendEmail: 'send-email',
    sendWhatsApp: 'send-whatsapp',
    /** Apply what SES and AiSensy report about sent messages. */
    providerEvents: 'provider-events',
    /** Housekeeping, including the worker heartbeat. */
    maintenance: 'maintenance',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
export const QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUES);

export const JOBS = {
    heartbeat: 'heartbeat',
    validateImport: 'validate-import',
    confirmImport: 'confirm-import',
    /** Once a minute: pick up the messages that are due. */
    dispatchDue: 'dispatch-due',
    /** Send one scheduled message. */
    sendMessage: 'send-message',
    /** Send a template to one address, for a person who wants to see it. Not tied to a run. */
    testSend: 'test-send',
    /** Email a new team member their temporary password. Not tied to a run or a lead. */
    sendTeamWelcome: 'send-team-welcome',
    /** Every few minutes: queue messages that were claimed but never sent, and settle ones stuck mid-send. */
    recoverStranded: 'recover-stranded',
    /** Apply one report from SES or AiSensy to the message it is about. */
    applyProviderEvent: 'apply-provider-event',
} as const;

/** Retries ride out throttling and short outages: 30 s, 1 min, 2 min, 4 min. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600 },
};

/**
 * A report can reach us before the sender has finished saving that the message went out, so the worker may
 * have to ask for it again a little later. Short retries, and more of them, than the default.
 */
export const providerEventJobOptions = (eventId: string): JobsOptions => ({
    ...DEFAULT_JOB_OPTIONS,
    // The id is the report's own, so the same report queued twice is one job.
    jobId: eventId,
    attempts: 8,
    backoff: { type: 'exponential', delay: 10_000 },
});
