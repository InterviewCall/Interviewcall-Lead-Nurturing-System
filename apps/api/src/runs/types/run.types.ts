import type {
    Channel,
    EnrollmentStatus,
    RunStatus,
    StopReason,
} from '@app/prisma';

export interface RunInput {
    sequenceId?: number | undefined;
    senderProfileId?: number | undefined;
    importBatchId?: number | undefined;
    leadIds?: number[] | undefined;
    startAt?: string | undefined;
    dryRun: boolean;
    dayMinutes?: number | null | undefined;
}

export interface CreateRunInput extends RunInput {
    name: string;
}

export type ListRunsQuery = {
    page: number;
    pageSize: number;
    status?: RunStatus | undefined;
};

export type ListRunLeadsQuery = {
    page: number;
    pageSize: number;
    status?: EnrollmentStatus | undefined;
    q?: string | undefined;
};

export type StatusCounts = Record<string, number>;

export interface RunSummary {
    id: number;
    name: string;
    status: RunStatus;
    startAt: Date;
    dryRun: boolean;
    dayMinutes: number | null;
    importBatchId: number | null;
    sequence: { id: number; key: string; version: number; name: string };
    senderProfile: { id: number; name: string };
    createdBy: { id: number; fullName: string };
    pausedAt: Date | null;
    completedAt: Date | null;
    cancelledAt: Date | null;
    createdAt: Date;
    leads: {
        total: number;
        active: number;
        completed: number;
        stopped: number;
    };
    messages: StatusCounts;
    /** What recipients did with what was delivered. Opens are indicative: some mail apps load images unprompted. */
    engagement: { opened: number; clicked: number };
}

export interface RunDay {
    day: number;
    channel: Channel;
    templateKey: string;
    firstDueAt: Date | null;
    lastDueAt: Date | null;
    counts: StatusCounts;
    opened: number;
}

export interface RunDetail extends RunSummary {
    days: RunDay[];
}

export interface RunPlanView {
    sequence: { id: number; name: string };
    senderProfile: { id: number; name: string };
    requested: number;
    enrolled: number;
    skipped: { alreadyInRun: number; unreachable: number; notFound: number };
    channels: {
        withoutPhone: number;
        emailBlocked: number;
        whatsappBlocked: number;
    };
    messages: {
        total: number;
        byDay: { day: number; channel: Channel; count: number; dueAt: Date }[];
    };
    firstSendAt: Date | null;
    lastSendAt: Date | null;
    dryRun: boolean;
    dayMinutes: number | null;
}

export interface RunLeadRow {
    enrollmentId: number;
    status: EnrollmentStatus;
    stopReason: StopReason | null;
    stoppedAt: Date | null;
    lead: { id: number; fullName: string; email: string; phone: string | null };
    messages: StatusCounts;
    nextDueAt: Date | null;
}

export interface TimelineMessage {
    id: number;
    day: number;
    channel: Channel;
    templateKey: string;
    status: string;
    dueAt: Date;
    sentAt: Date | null;
    deliveredAt: Date | null;
    delayedAt: Date | null;
    openedAt: Date | null;
    clickedAt: Date | null;
    attempts: number;
    lastError: string | null;
    events: { type: string; detail: string | null; occurredAt: Date }[];
}

export interface TimelineEnrollment {
    enrollmentId: number;
    status: EnrollmentStatus;
    stopReason: StopReason | null;
    run: { id: number; name: string; status: RunStatus; dryRun: boolean };
    messages: TimelineMessage[];
}
