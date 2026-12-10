import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { JOBS, QUEUES, sendJobId, type SendMessageJob } from '@app/contracts';
import { Channel } from '@app/prisma';
import type { Queue } from 'bullmq';
import { EngineRepository } from './engine.repository.js';

/** A message claimed this long ago and still not sent has probably lost its job. */
export const STRANDED_AFTER_MS = 10 * 60_000;
/** A message mid-send this long is not going to finish. */
export const STUCK_SENDING_AFTER_MS = 30 * 60_000;
const RECOVER_BATCH = 500;

export interface RecoveryReport {
    requeued: number;
    unsettled: number;
}

/**
 * Repairs what a crash or a Redis that lost its data leaves behind. Claiming a message and queueing its job
 * are two steps, so a message can be QUEUED in the database with no job anywhere.
 */
@Injectable()
export class StrandedService {
    private readonly logger = new Logger(StrandedService.name);

    constructor(
        private readonly repo: EngineRepository,
        @InjectQueue(QUEUES.sendEmail) private readonly emailQueue: Queue,
        @InjectQueue(QUEUES.sendWhatsApp) private readonly whatsappQueue: Queue,
    ) {}

    async recover(now: Date = new Date()): Promise<RecoveryReport> {
        const stranded = await this.repo.strandedQueued(
            new Date(now.getTime() - STRANDED_AFTER_MS),
            RECOVER_BATCH,
        );
        let requeued = 0;
        for (const message of stranded) {
            const queue =
                message.channel === Channel.EMAIL
                    ? this.emailQueue
                    : this.whatsappQueue;
            if (await this.requeue(queue, message.id)) requeued += 1;
        }

        // It may have gone out: a person decides, and it is not sent again.
        const unsettled = await this.repo.settleStuckSending(
            new Date(now.getTime() - STUCK_SENDING_AFTER_MS),
            'Stopped mid-send, so it may or may not have gone out',
        );

        if (requeued + unsettled > 0)
            this.logger.warn(
                `Queued ${requeued} stranded messages again; ${unsettled} were stuck mid-send and are now UNKNOWN`,
            );
        return { requeued, unsettled };
    }

    private async requeue(queue: Queue, messageId: number): Promise<boolean> {
        const jobId = sendJobId(messageId);
        const existing = await queue.getJob(jobId);
        if (existing) {
            const state = await existing.getState();
            // Still on its way (waiting, running, or waiting out a retry delay): leave it be.
            if (state !== 'completed' && state !== 'failed') return false;
            // A finished job of the same id would make queueing it again a silent no-op.
            await existing.remove();
        }
        await queue.add(
            JOBS.sendMessage,
            { messageId } satisfies SendMessageJob,
            { jobId },
        );
        return true;
    }
}
