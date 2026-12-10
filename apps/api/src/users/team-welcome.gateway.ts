import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { REDIS_CONFIG, redisConnection, type RedisConfig } from '@app/common';
import {
    JOBS,
    QUEUES,
    TEAM_WELCOME_WAIT_MS,
    type TeamWelcomeJob,
} from '@app/contracts';
import { Queue, QueueEvents } from 'bullmq';
import type { WelcomeEmailOutcome } from './types/user.types.js';

/**
 * Hands the welcome email to the worker, which owns the email provider, and waits a little for the answer so the
 * admin can be told whether it went. It never throws: a welcome email that cannot be sent must not undo adding the
 * person, because the admin still has the password on screen and can pass it on.
 */
@Injectable()
export class TeamWelcomeGateway implements OnModuleDestroy {
    private readonly logger = new Logger(TeamWelcomeGateway.name);
    private events: QueueEvents | undefined;

    constructor(
        @InjectQueue(QUEUES.sendEmail) private readonly queue: Queue,
        @Inject(REDIS_CONFIG) private readonly redis: RedisConfig,
    ) {}

    async send(job: TeamWelcomeJob): Promise<WelcomeEmailOutcome> {
        let queued;
        try {
            const events = await this.eventsFor();
            // One try only, so nobody is mailed the same password twice. The job holds the password in clear, so it
            // is removed the moment it succeeds and a few minutes after it fails.
            queued = await this.queue.add(JOBS.sendTeamWelcome, job, {
                attempts: 1,
                removeOnComplete: true,
                removeOnFail: { age: 600 },
            });
            await queued.waitUntilFinished(events, TEAM_WELCOME_WAIT_MS);
            return { status: 'sent' };
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            if (queued && /timed out before finishing/i.test(message))
                return { status: 'queued' };
            this.logger.warn(
                `Welcome email for user ${job.userId} was not sent: ${message}`,
            );
            return queued
                ? { status: 'failed', message }
                : {
                      status: 'failed',
                      message: 'The email queue could not be reached',
                  };
        }
    }

    private async eventsFor(): Promise<QueueEvents> {
        if (!this.events) {
            this.events = new QueueEvents(QUEUES.sendEmail, {
                connection: redisConnection(this.redis),
                prefix: this.redis.prefix,
            });
            this.events.on('error', (error) =>
                this.logger.warn(`Queue events: ${error.message}`),
            );
        }
        await this.events.waitUntilReady();
        return this.events;
    }

    async onModuleDestroy(): Promise<void> {
        await this.events?.close();
    }
}
