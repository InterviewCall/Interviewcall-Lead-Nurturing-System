import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { JOBS, QUEUES, sendJobId, type SendMessageJob } from '@app/contracts';
import { isWithinSendWindow } from '@app/scheduling';
import { Channel } from '@app/prisma';
import type { Queue } from 'bullmq';
import { EngineRepository } from './engine.repository.js';

/** Most messages queued for one channel in a tick. */
export const DISPATCH_BATCH = 1_000;
/** A channel with this many messages already waiting for the provider is left alone until it has drained. */
export const MAX_BACKLOG = 2_000;

export interface DispatchReport {
    queued: Record<Channel, number>;
    finishedLeads: number;
    finishedRuns: number;
}

/**
 * Once a minute: starts the runs whose time has come, queues the messages that are due, and closes the leads
 * and runs that have nothing left to send.
 */
@Injectable()
export class DispatchService {
    private readonly logger = new Logger(DispatchService.name);

    constructor(
        private readonly repo: EngineRepository,
        @InjectQueue(QUEUES.sendEmail) private readonly emailQueue: Queue,
        @InjectQueue(QUEUES.sendWhatsApp) private readonly whatsappQueue: Queue,
    ) {}

    async tick(now: Date = new Date()): Promise<DispatchReport> {
        await this.repo.startDueRuns(now);

        const calendarOpen = isWithinSendWindow(now);
        const queued = {
            [Channel.EMAIL]: await this.dispatch(
                Channel.EMAIL,
                this.emailQueue,
                now,
                calendarOpen,
            ),
            [Channel.WHATSAPP]: await this.dispatch(
                Channel.WHATSAPP,
                this.whatsappQueue,
                now,
                calendarOpen,
            ),
        };

        const finishedLeads = await this.repo.finishEnrollments();
        const finishedRuns = await this.repo.finishRuns(now);

        if (queued.EMAIL + queued.WHATSAPP + finishedLeads + finishedRuns > 0)
            this.logger.log(
                `Queued ${queued.EMAIL} emails and ${queued.WHATSAPP} WhatsApp messages; finished ${finishedLeads} leads and ${finishedRuns} runs`,
            );
        return { queued, finishedLeads, finishedRuns };
    }

    private async dispatch(
        channel: Channel,
        queue: Queue,
        now: Date,
        calendarOpen: boolean,
    ): Promise<number> {
        const room = MAX_BACKLOG - (await queue.getWaitingCount());
        if (room <= 0) return 0;

        const due = await this.repo.dueMessages({
            now,
            channel,
            calendarOpen,
            limit: Math.min(room, DISPATCH_BATCH),
        });
        if (due.length === 0) return 0;

        // A lead gets their days in order: a later day waits until the earlier ones have been sent.
        const first = await this.repo.earliestOpenDays(
            due.map((message) => message.enrollmentId),
        );
        const ready = due.filter(
            (message) => message.day === first.get(message.enrollmentId),
        );

        const claimed = await this.repo.claim(
            ready.map((message) => message.id),
            now,
        );
        if (claimed.length === 0) return 0;

        try {
            await queue.addBulk(
                claimed.map((messageId) => ({
                    name: JOBS.sendMessage,
                    data: { messageId } satisfies SendMessageJob,
                    opts: { jobId: sendJobId(messageId) },
                })),
            );
        } catch (error) {
            // Redis is unreachable. Give the messages back, so the next tick tries them again.
            await this.repo.unclaim(claimed).catch(() => undefined);
            throw error;
        }
        return claimed.length;
    }
}
