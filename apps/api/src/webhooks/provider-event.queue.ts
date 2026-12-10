import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import {
    JOBS,
    providerEventJobOptions,
    QUEUES,
    type ProviderEventJob,
} from '@app/contracts';
import type { Queue } from 'bullmq';

/**
 * Hands a provider's report to the worker. The webhook answers the provider as soon as the report is queued,
 * so a slow database never makes SES or AiSensy time out and send it all again.
 */
@Injectable()
export class ProviderEventQueue {
    constructor(
        @InjectQueue(QUEUES.providerEvents) private readonly queue: Queue,
    ) {}

    async enqueue(event: ProviderEventJob): Promise<void> {
        await this.queue.add(
            JOBS.applyProviderEvent,
            event,
            providerEventJobOptions(event.eventId),
        );
    }
}
