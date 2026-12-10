import {
    JOBS,
    QUEUES,
    type SendMessageJob,
    type TeamWelcomeJob,
    type TestSendJob,
} from '@app/contracts';
import { Inject } from '@nestjs/common';
import { Processor } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { readSendLimits } from '../config/worker.config.js';
import { LoggedWorkerHost } from '../queues/logged-worker-host.js';
import { SendService } from './send.service.js';
import { TeamWelcomeService } from './team-welcome.service.js';
import { TestSendService } from './test-send.service.js';

// Fixed when the worker starts: BullMQ takes its limits then.
const limits = readSendLimits();

/**
 * Runs a send job, or a test send. The two channels differ only in the queue, and so in their speed limit.
 *
 * The parameters are injected by name. This base class has no decorator of its own, so TypeScript writes no type
 * information for its constructor, and Nest would build the two subclasses with nothing in it.
 */
abstract class SendProcessor extends LoggedWorkerHost {
    constructor(
        @Inject(SendService) private readonly sender: SendService,
        @Inject(TestSendService) private readonly testSender: TestSendService,
        @Inject(TeamWelcomeService)
        private readonly welcomer: TeamWelcomeService,
    ) {
        super();
    }

    async process(job: Job): Promise<unknown> {
        switch (job.name) {
            case JOBS.sendMessage: {
                const { messageId } = job.data as Partial<SendMessageJob>;
                if (
                    typeof messageId !== 'number' ||
                    !Number.isInteger(messageId)
                )
                    throw new Error(`Send job ${job.id} has no message id`);
                const attempts = job.opts.attempts ?? 1;
                await this.sender.send(
                    messageId,
                    job.attemptsMade + 1 >= attempts,
                );
                return;
            }
            case JOBS.testSend:
                return this.testSender.send(job.data as TestSendJob);
            case JOBS.sendTeamWelcome:
                return this.welcomer.send(job.data as TeamWelcomeJob);
            default:
                throw new Error(`Unknown send job: ${job.name}`);
        }
    }
}

@Processor(QUEUES.sendEmail, {
    concurrency: limits.concurrency,
    limiter: { max: limits.emailPerSecond, duration: 1_000 },
})
export class EmailSendProcessor extends SendProcessor {}

@Processor(QUEUES.sendWhatsApp, {
    concurrency: limits.concurrency,
    limiter: { max: limits.whatsappPerSecond, duration: 1_000 },
})
export class WhatsAppSendProcessor extends SendProcessor {}
