import type {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    StopReason,
} from '@app/prisma';

/** What the failures view can show: what failed outright, what may or may not have gone, and what bounced. */
export const LISTED_STATUSES = [
    'FAILED',
    'UNKNOWN',
    'BOUNCED',
    'COMPLAINED',
] as const;
export type ListedStatus = (typeof LISTED_STATUSES)[number];

/** The only statuses a person can send again. */
export const RETRYABLE_STATUSES: readonly MessageStatus[] = [
    'FAILED',
    'UNKNOWN',
];

export interface MessageFilter {
    status: ListedStatus;
    channel?: Channel | undefined;
    runId?: number | undefined;
    /** Exactly this error text, as listed by the reasons. */
    reason?: string | undefined;
    /** Matches the error text, or the lead's name, email or phone. */
    q?: string | undefined;
}

export interface ListMessagesQuery extends MessageFilter {
    page: number;
    pageSize: number;
}

export interface MessageRow {
    id: number;
    status: MessageStatus;
    channel: Channel;
    day: number;
    templateKey: string;
    lastError: string | null;
    attempts: number;
    dueAt: Date;
    sentAt: Date | null;
    updatedAt: Date;
    lead: { id: number; fullName: string; email: string; phone: string | null };
    run: { id: number; name: string; dryRun: boolean };
    enrollment: {
        id: number;
        status: EnrollmentStatus;
        stopReason: StopReason | null;
    };
}

export interface FailureReason {
    reason: string;
    count: number;
}

export type RetryRequest =
    | { ids: number[]; confirmUnknown: boolean }
    | { filter: MessageFilter; confirmUnknown: boolean };

export interface RetryResult {
    retried: number;
    skipped: { reason: string; count: number }[];
}
