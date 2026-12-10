import { Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { JOBS, QUEUES, type ProviderEventJob } from '@app/contracts';
import type { Job } from 'bullmq';
import { LoggedWorkerHost } from '../queues/logged-worker-host.js';
import {
    ProviderEventService,
    type EventOutcome,
} from './provider-event.service.js';

/** Applies what SES and AiSensy report about the messages we sent. */
@Processor(QUEUES.providerEvents, { concurrency: 5 })
export class ProviderEventProcessor extends LoggedWorkerHost {
    constructor(
        @Inject(ProviderEventService)
        private readonly events: ProviderEventService,
    ) {
        super();
    }

    async process(job: Job): Promise<EventOutcome> {
        if (job.name !== JOBS.applyProviderEvent)
            throw new Error(`Unknown provider-events job: ${job.name}`);
        return this.events.apply(job.data as ProviderEventJob);
    }
}
