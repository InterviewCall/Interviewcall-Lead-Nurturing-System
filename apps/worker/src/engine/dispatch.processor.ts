import { OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor } from '@nestjs/bullmq';
import { JOBS, QUEUES } from '@app/contracts';
import type { Job, Queue } from 'bullmq';
import { keepScheduled } from '../queues/keep-scheduled.js';
import { LoggedWorkerHost } from '../queues/logged-worker-host.js';
import { DispatchService } from './dispatch.service.js';

export const DISPATCH_EVERY_MS = 60_000;

/**
 * The once-a-minute tick that moves due messages to the senders. One at a time: a second tick would only
 * find the first one's work claimed.
 */
@Processor(QUEUES.dispatch, { concurrency: 1 })
export class DispatchProcessor
    extends LoggedWorkerHost
    implements OnModuleInit
{
    constructor(
        @InjectQueue(QUEUES.dispatch) private readonly queue: Queue,
        private readonly dispatcher: DispatchService,
    ) {
        super();
    }

    async onModuleInit(): Promise<void> {
        await keepScheduled(
            this.queue,
            () => this.schedule(),
            (error) =>
                this.logger.error(
                    `Could not schedule the dispatcher again: ${error.message}`,
                ),
        );
    }

    /** A scheduler under a fixed id, so any number of workers still tick once a minute. Also ticks at once. */
    private async schedule(): Promise<void> {
        const opts = { attempts: 1, removeOnComplete: true, removeOnFail: 10 };
        await this.queue.upsertJobScheduler(
            JOBS.dispatchDue,
            { every: DISPATCH_EVERY_MS },
            { name: JOBS.dispatchDue, opts },
        );
        await this.queue.add(JOBS.dispatchDue, {}, opts);
    }

    async process(job: Job): Promise<void> {
        if (job.name !== JOBS.dispatchDue)
            throw new Error(`Unknown dispatch job: ${job.name}`);
        await this.dispatcher.tick();
    }
}
