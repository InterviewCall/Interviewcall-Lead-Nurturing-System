import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { REDIS_CONFIG, redisConnection, type RedisConfig } from '@app/common';
import {
    JOBS,
    QUEUES,
    TEST_SEND_WAIT_MS,
    type TestSendJob,
    type TestSendResult,
} from '@app/contracts';
import { Channel } from '@app/prisma';
import { Queue, QueueEvents } from 'bullmq';
import type { TestSendOutcome } from './types/sequence.types.js';

/** The provider or the template said no. The message is for the person who asked. */
export class TestSendFailed extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'TestSendFailed';
    }
}

/**
 * Hands a test send to the worker, which owns the providers, and waits a little for the answer. A test that
 * the worker has not picked up yet is reported as queued instead of making the person wait.
 */
@Injectable()
export class TestSendGateway implements OnModuleDestroy {
    private readonly logger = new Logger(TestSendGateway.name);
    private readonly events = new Map<string, QueueEvents>();

    constructor(
        @InjectQueue(QUEUES.sendEmail) private readonly emailQueue: Queue,
        @InjectQueue(QUEUES.sendWhatsApp) private readonly whatsappQueue: Queue,
        @Inject(REDIS_CONFIG) private readonly redis: RedisConfig,
    ) {}

    async send(channel: Channel, job: TestSendJob): Promise<TestSendOutcome> {
        const name =
            channel === Channel.EMAIL ? QUEUES.sendEmail : QUEUES.sendWhatsApp;
        const queue =
            channel === Channel.EMAIL ? this.emailQueue : this.whatsappQueue;
        const events = await this.eventsFor(name);

        // One try only: a test that cannot be sent should say so, not retry in the background.
        const queued = await queue.add(JOBS.testSend, job, {
            attempts: 1,
            removeOnComplete: { age: 60 },
            removeOnFail: { age: 300 },
        });
        try {
            const result = (await queued.waitUntilFinished(
                events,
                TEST_SEND_WAIT_MS,
            )) as TestSendResult;
            return {
                status: 'sent',
                providerMessageId: result.providerMessageId,
            };
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            if (/timed out before finishing/i.test(message))
                return { status: 'queued', providerMessageId: null };
            throw new TestSendFailed(message);
        }
    }

    private async eventsFor(name: string): Promise<QueueEvents> {
        let events = this.events.get(name);
        if (!events) {
            events = new QueueEvents(name, {
                connection: redisConnection(this.redis),
                prefix: this.redis.prefix,
            });
            events.on('error', (error) =>
                this.logger.warn(`Queue events for ${name}: ${error.message}`),
            );
            this.events.set(name, events);
        }
        await events.waitUntilReady();
        return events;
    }

    async onModuleDestroy(): Promise<void> {
        await Promise.all([...this.events.values()].map((e) => e.close()));
    }
}
