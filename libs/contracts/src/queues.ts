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
} as const;

/** Retries ride out throttling and short outages: 30 s, 1 min, 2 min, 4 min. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600 },
};
