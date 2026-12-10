import { Injectable, Logger } from '@nestjs/common';
import type { ProviderEventJob } from '@app/contracts';
import { DatabaseService, suppressAddress } from '@app/database';
import { Channel, Prisma, SuppressionReason } from '@app/prisma';
import {
    FAILURE_TYPES,
    isTooEarly,
    movesFrom,
    statusAfter,
} from './event-effects.js';

export type EventOutcome = 'applied' | 'duplicate' | 'unmatched';

/** A report arrived before the sender had saved that the message went out. The job is tried again shortly. */
export class MessageNotSentYetError extends Error {
    constructor(messageId: number, status: string) {
        super(
            `Message ${messageId} is still ${status}; its report will be applied on a later attempt`,
        );
        this.name = 'MessageNotSentYetError';
    }
}

const REF = /^\d{1,12}$/;
const MAX_PAYLOAD_CHARS = 20_000;

/** Whether a report is small enough to keep as received. A few have long headers; those are kept without it. */
const keepablePayload = (
    payload: unknown,
): Prisma.InputJsonValue | undefined => {
    if (payload === undefined || payload === null) return undefined;
    try {
        return JSON.stringify(payload).length <= MAX_PAYLOAD_CHARS
            ? (payload as Prisma.InputJsonValue)
            : undefined;
    } catch {
        return undefined;
    }
};

/**
 * Applies one report from SES or AiSensy to the message it is about: the status moves forward, the delivered,
 * opened and clicked times are filled in, the report itself is kept, and a bad address or a spam complaint puts
 * the person on the do-not-contact list. Everything for one report happens in one transaction, so a report is
 * either fully applied or not at all, and receiving it twice changes nothing.
 */
@Injectable()
export class ProviderEventService {
    private readonly logger = new Logger(ProviderEventService.name);

    constructor(private readonly db: DatabaseService) {}

    async apply(job: ProviderEventJob, now = new Date()): Promise<EventOutcome> {
        const message = await this.findMessage(job);
        if (!message) {
            this.logger.debug(
                `Report ${job.eventId} (${job.type}) is not about a message of ours`,
            );
            return 'unmatched';
        }
        if (isTooEarly(message.status))
            throw new MessageNotSentYetError(message.id, message.status);

        const at = new Date(job.at);
        const when = Number.isNaN(at.getTime()) ? now : at;

        return this.transaction(async (tx) => {
            // Reports for one message come in bursts (delivered, opened, clicked within moments) and the worker
            // takes several at once. Taking the message's row first makes them wait for each other. Without it
            // each would hold a shared lock on the row and then ask for an exclusive one: a deadlock every time.
            await tx.$queryRaw`SELECT id FROM messages WHERE id = ${message.id} FOR UPDATE`;
            const current = await tx.message.findUniqueOrThrow({
                where: { id: message.id },
                select: { status: true },
            });
            // The sender may have finished while this waited for the lock; it may also not have.
            if (isTooEarly(current.status))
                throw new MessageNotSentYetError(message.id, current.status);

            const seen = await tx.messageEvent.findUnique({
                where: { providerEventId: job.eventId },
                select: { id: true },
            });
            if (seen) return 'duplicate';

            await tx.messageEvent.create({
                data: {
                    messageId: message.id,
                    type: job.type,
                    detail: job.detail,
                    providerEventId: job.eventId,
                    occurredAt: when,
                    payload: keepablePayload(job.payload),
                },
            });

            const failure = FAILURE_TYPES.includes(job.type);
            const next = statusAfter(current.status, job.type);
            if (next) {
                // Conditional, so a report that races another one never moves a message backwards.
                await tx.message.updateMany({
                    where: {
                        id: message.id,
                        status: { in: movesFrom(job.type) },
                    },
                    data: {
                        status: next,
                        ...(failure && job.detail
                            ? { lastError: job.detail.slice(0, 500) }
                            : {}),
                    },
                });
            }
            await this.fillTimes(tx, message.id, job.type, when);

            await this.protectTheAddress(
                tx,
                job,
                message.enrollment.lead.email,
                now,
            );
            return 'applied';
        });
    }

    /**
     * A transaction that lost a race with another one (MySQL's deadlock or write conflict, which Prisma reports
     * as P2034) is simply run again, a moment later. Nothing in it was saved.
     */
    private async transaction<T>(
        work: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
        for (let attempt = 1; ; attempt += 1) {
            try {
                return await this.db.$transaction(work);
            } catch (error) {
                const conflict =
                    error instanceof Prisma.PrismaClientKnownRequestError &&
                    error.code === 'P2034';
                if (!conflict || attempt >= 4) throw error;
                await new Promise((resolve) =>
                    setTimeout(resolve, 40 * attempt + Math.random() * 120),
                );
            }
        }
    }

    /** SES reports carry our own message id; AiSensy ones carry the id AiSensy gave back when we sent. */
    private async findMessage(job: ProviderEventJob) {
        const select = {
            id: true,
            status: true,
            channel: true,
            enrollment: { select: { lead: { select: { email: true } } } },
        } satisfies Prisma.MessageSelect;

        if (job.messageRef !== undefined) {
            // Test emails carry a reference of their own, which is not a message.
            if (!REF.test(job.messageRef)) return null;
            const message = await this.db.message.findUnique({
                where: { id: Number(job.messageRef) },
                select,
            });
            return message && this.channelFits(job, message.channel)
                ? message
                : null;
        }
        if (job.providerMessageIds && job.providerMessageIds.length > 0) {
            return this.db.message.findFirst({
                where: {
                    providerMessageId: { in: job.providerMessageIds },
                    channel: this.channelOf(job),
                },
                select,
            });
        }
        return null;
    }

    private channelOf = (job: ProviderEventJob): Channel =>
        job.provider === 'ses' ? Channel.EMAIL : Channel.WHATSAPP;

    private channelFits = (job: ProviderEventJob, channel: Channel): boolean =>
        channel === this.channelOf(job);

    private async fillTimes(
        tx: Prisma.TransactionClient,
        id: number,
        type: ProviderEventJob['type'],
        at: Date,
    ): Promise<void> {
        // Each time is set once, to the first report, so a repeated open does not move it.
        const column = {
            delivered: 'deliveredAt',
            delayed: 'delayedAt',
            opened: 'openedAt',
            clicked: 'clickedAt',
        } as const;
        if (!(type in column)) return;
        const name = column[type as keyof typeof column];
        await tx.message.updateMany({
            where: { id, [name]: null },
            data: { [name]: at },
        });
    }

    /**
     * A bad address and a spam complaint are not just recorded: the person must not be written to again.
     * Soft bounces ("mailbox full") are not an address problem and change nothing here.
     */
    private async protectTheAddress(
        tx: Prisma.TransactionClient,
        job: ProviderEventJob,
        email: string,
        now: Date,
    ): Promise<void> {
        if (job.provider !== 'ses') return;
        if (job.type === 'complained') {
            const result = await suppressAddress(tx, {
                channel: Channel.EMAIL,
                address: email,
                reason: SuppressionReason.COMPLAINED,
                note: job.detail,
                now,
            });
            this.logger.log(
                `Spam complaint: ${email} is now on the do-not-contact list; ${result.stoppedEnrollments} sequence(s) stopped, ${result.cancelledMessages} message(s) cancelled`,
            );
        } else if (job.type === 'bounced' && job.permanent) {
            const result = await suppressAddress(tx, {
                channel: Channel.EMAIL,
                address: email,
                reason: SuppressionReason.HARD_BOUNCE,
                note: job.detail,
                now,
            });
            this.logger.log(
                `Permanent bounce: ${email} is now on the do-not-contact list for email; ${result.cancelledMessages} message(s) cancelled`,
            );
        }
    }
}

