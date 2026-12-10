import { Injectable } from '@nestjs/common';
import type { SuppressionEntry } from '@app/common';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    RunStatus,
    type Prisma,
} from '@app/prisma';

/** A message that is still waiting for its turn or in the middle of it. */
export const OPEN_STATUSES = [
    MessageStatus.SCHEDULED,
    MessageStatus.QUEUED,
    MessageStatus.SENDING,
];

const sendSelect = {
    id: true,
    status: true,
    day: true,
    channel: true,
    attempts: true,
    enrollmentId: true,
    runId: true,
    template: {
        select: {
            id: true,
            key: true,
            subject: true,
            html: true,
            text: true,
            campaignName: true,
            campaignParams: true,
        },
    },
    enrollment: {
        select: {
            status: true,
            lead: {
                select: {
                    id: true,
                    fullName: true,
                    email: true,
                    phone: true,
                    company: true,
                    source: { select: { footerText: true } },
                },
            },
        },
    },
    run: {
        select: {
            id: true,
            status: true,
            dryRun: true,
            dayMinutes: true,
            sequenceId: true,
            sequence: { select: { id: true, linkUrl: true } },
            senderProfile: {
                select: {
                    fromName: true,
                    fromEmail: true,
                    replyTo: true,
                    sesConfigurationSet: true,
                    footer: true,
                },
            },
        },
    },
} satisfies Prisma.MessageSelect;

/** Everything needed to decide about, and then send, one message. */
export type MessageToSend = Prisma.MessageGetPayload<{
    select: typeof sendSelect;
}>;

export interface DueMessage {
    id: number;
    enrollmentId: number;
    day: number;
}

export interface StrandedMessage {
    id: number;
    channel: Channel;
}

/** Every query the dispatcher, the senders and the recovery job make. */
@Injectable()
export class EngineRepository {
    constructor(private readonly db: DatabaseService) {}

    // --- Dispatching ---

    /** A run whose Day 0 time has come starts running. */
    async startDueRuns(now: Date): Promise<number> {
        const { count } = await this.db.run.updateMany({
            where: { status: RunStatus.SCHEDULED, startAt: { lte: now } },
            data: { status: RunStatus.RUNNING },
        });
        return count;
    }

    /**
     * Messages that are due, oldest first. A run on the real calendar only sends while the send window is
     * open; a run on the test clock sends at any hour.
     */
    async dueMessages(args: {
        now: Date;
        channel: Channel;
        calendarOpen: boolean;
        limit: number;
    }): Promise<DueMessage[]> {
        return this.db.message.findMany({
            where: {
                status: MessageStatus.SCHEDULED,
                channel: args.channel,
                dueAt: { lte: args.now },
                enrollment: { status: EnrollmentStatus.ACTIVE },
                run: {
                    status: RunStatus.RUNNING,
                    ...(args.calendarOpen ? {} : { dayMinutes: { not: null } }),
                },
            },
            orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
            take: args.limit,
            select: { id: true, enrollmentId: true, day: true },
        });
    }

    /** For each lead, the first day that still has something to send. Later days wait for it. */
    async earliestOpenDays(
        enrollmentIds: number[],
    ): Promise<Map<number, number>> {
        if (enrollmentIds.length === 0) return new Map();
        const rows = await this.db.message.groupBy({
            by: ['enrollmentId'],
            where: {
                enrollmentId: { in: enrollmentIds },
                status: { in: OPEN_STATUSES },
            },
            _min: { day: true },
        });
        return new Map(
            rows.map((row) => [row.enrollmentId, row._min.day ?? Infinity]),
        );
    }

    /**
     * Moves each message from SCHEDULED to QUEUED, but only if it still is SCHEDULED, so two dispatchers (or
     * a dispatcher and a person pausing the run) can never both have it. Returns the ones that were won.
     */
    async claim(ids: number[], now: Date): Promise<number[]> {
        if (ids.length === 0) return [];
        const results = await this.db.$transaction(
            ids.map((id) =>
                this.db.message.updateMany({
                    where: { id, status: MessageStatus.SCHEDULED },
                    data: { status: MessageStatus.QUEUED, queuedAt: now },
                }),
            ),
        );
        return ids.filter((_, index) => results[index]!.count === 1);
    }

    /** Gives messages back that were claimed but could not be queued. */
    async unclaim(ids: number[]): Promise<void> {
        if (ids.length === 0) return;
        await this.db.message.updateMany({
            where: { id: { in: ids }, status: MessageStatus.QUEUED },
            data: { status: MessageStatus.SCHEDULED, queuedAt: null },
        });
    }

    /** A lead with nothing left to send is done. */
    async finishEnrollments(): Promise<number> {
        const { count } = await this.db.enrollment.updateMany({
            where: {
                status: EnrollmentStatus.ACTIVE,
                run: { status: RunStatus.RUNNING },
                messages: { none: { status: { in: OPEN_STATUSES } } },
            },
            // Frees the lead for another run of the same sequence.
            data: { status: EnrollmentStatus.COMPLETED, activeKey: null },
        });
        return count;
    }

    /** A run with no lead left in it is done. */
    async finishRuns(now: Date): Promise<number> {
        const { count } = await this.db.run.updateMany({
            where: {
                status: RunStatus.RUNNING,
                enrollments: { none: { status: EnrollmentStatus.ACTIVE } },
            },
            data: { status: RunStatus.COMPLETED, completedAt: now },
        });
        return count;
    }

    // --- Sending ---

    async messageToSend(id: number): Promise<MessageToSend | null> {
        return this.db.message.findUnique({
            where: { id },
            select: sendSelect,
        });
    }

    /** The utm_content that traces a visit to this message. */
    async utmContent(
        sequenceId: number,
        day: number,
        channel: Channel,
    ): Promise<string | null> {
        const step = await this.db.sequenceStep.findUnique({
            where: { sequenceId_day_channel: { sequenceId, day, channel } },
            select: { utmContent: true },
        });
        return step?.utmContent ?? null;
    }

    /** Every do-not-contact entry that matches this person's email or phone. */
    async suppressionsFor(
        email: string,
        phone: string | null,
    ): Promise<SuppressionEntry[]> {
        return this.db.suppression.findMany({
            where: {
                OR: [
                    { channel: Channel.EMAIL, address: email },
                    ...(phone
                        ? [{ channel: Channel.WHATSAPP, address: phone }]
                        : []),
                ],
            },
            select: { channel: true, reason: true },
        });
    }

    /** QUEUED -> SENDING. False if someone else got there first. */
    async markSending(id: number): Promise<boolean> {
        const { count } = await this.db.message.updateMany({
            where: { id, status: MessageStatus.QUEUED },
            data: {
                status: MessageStatus.SENDING,
                attempts: { increment: 1 },
            },
        });
        return count === 1;
    }

    async markSent(
        id: number,
        providerMessageId: string,
        sentAt: Date,
    ): Promise<boolean> {
        const { count } = await this.db.message.updateMany({
            where: { id, status: MessageStatus.SENDING },
            data: {
                status: MessageStatus.SENT,
                providerMessageId,
                sentAt,
                lastError: null,
            },
        });
        return count === 1;
    }

    /** Ends a message that is queued or being sent with the status that says what happened. */
    async settle(
        id: number,
        from: MessageStatus[],
        to: 'FAILED' | 'UNKNOWN' | 'CANCELLED',
        error: string,
    ): Promise<boolean> {
        const { count } = await this.db.message.updateMany({
            where: { id, status: { in: from } },
            data: { status: MessageStatus[to], lastError: error.slice(0, 500) },
        });
        return count === 1;
    }

    /** A send that failed in a way that is safe to try again goes back to the queue for its retry. */
    async backToQueue(id: number, error: string): Promise<void> {
        await this.db.message.updateMany({
            where: { id, status: MessageStatus.SENDING },
            data: {
                status: MessageStatus.QUEUED,
                lastError: error.slice(0, 500),
            },
        });
    }

    /** A message that was queued when its run was paused waits to be dispatched again after the resume. */
    async release(id: number): Promise<void> {
        await this.db.message.updateMany({
            where: { id, status: MessageStatus.QUEUED },
            data: { status: MessageStatus.SCHEDULED, queuedAt: null },
        });
    }

    /** What a dry run records instead of a provider's answer. */
    async recordDryRun(
        messageId: number,
        detail: string,
        payload: Prisma.InputJsonValue,
        at: Date,
    ): Promise<void> {
        await this.db.messageEvent.upsert({
            where: { providerEventId: `dry-run-${messageId}` },
            create: {
                messageId,
                type: 'dry_run',
                detail: detail.slice(0, 500),
                providerEventId: `dry-run-${messageId}`,
                occurredAt: at,
                payload,
            },
            update: {},
        });
    }

    /**
     * The catch-up rule. A lead who is behind gets one sequence day per day: the next day they have waits at
     * least until `earliest`. On schedule this changes nothing, because the next day is already later.
     */
    async postponeNextDay(
        enrollmentId: number,
        afterDay: number,
        earliest: Date,
    ): Promise<void> {
        const next = await this.db.message.aggregate({
            where: {
                enrollmentId,
                status: MessageStatus.SCHEDULED,
                day: { gt: afterDay },
            },
            _min: { day: true },
        });
        if (next._min.day === null) return;
        await this.db.message.updateMany({
            where: {
                enrollmentId,
                day: next._min.day,
                status: MessageStatus.SCHEDULED,
                dueAt: { lt: earliest },
            },
            data: { dueAt: earliest },
        });
    }

    // --- Recovery ---

    /** Messages claimed long ago whose job may be gone, for instance because Redis lost its data. */
    async strandedQueued(
        before: Date,
        limit: number,
    ): Promise<StrandedMessage[]> {
        return this.db.message.findMany({
            where: {
                status: MessageStatus.QUEUED,
                queuedAt: { lt: before },
            },
            orderBy: { id: 'asc' },
            take: limit,
            select: { id: true, channel: true },
        });
    }

    /** Messages stuck mid-send: they may have gone out, so they are never sent again. */
    async settleStuckSending(before: Date, error: string): Promise<number> {
        const { count } = await this.db.message.updateMany({
            where: { status: MessageStatus.SENDING, updatedAt: { lt: before } },
            data: { status: MessageStatus.UNKNOWN, lastError: error },
        });
        return count;
    }
}
