import { Inject, OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor } from '@nestjs/bullmq';
import { REDIS, REDIS_CONFIG, type RedisConfig } from '@app/common';
import {
    HEARTBEAT_EVERY_MS,
    HEARTBEAT_TTL_SECONDS,
    heartbeatKey,
    JOBS,
    QUEUES,
} from '@app/contracts';
import type { Job, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { keepScheduled } from '../queues/keep-scheduled.js';
import { LoggedWorkerHost } from '../queues/logged-worker-host.js';

/** Housekeeping. For now the heartbeat; recovering stuck messages and daily counts join it with the engine. */
@Processor(QUEUES.maintenance)
export class MaintenanceProcessor
    extends LoggedWorkerHost
    implements OnModuleInit
{
    constructor(
        @InjectQueue(QUEUES.maintenance) private readonly queue: Queue,
        @Inject(REDIS) private readonly redis: Redis,
        @Inject(REDIS_CONFIG) private readonly redisConfig: RedisConfig,
    ) {
        super();
    }

    /** A job scheduler lives in Redis under a fixed id, so any number of workers still beat once a minute. */
    async onModuleInit(): Promise<void> {
        await keepScheduled(
            this.queue,
            () => this.scheduleHeartbeat(),
            (error) =>
                this.logger.error(
                    `Could not schedule the heartbeat again: ${error.message}`,
                ),
        );
    }

    /** Also beats at once, so a deploy can tell within seconds that the new worker is taking jobs. */
    private async scheduleHeartbeat(): Promise<void> {
        const opts = { attempts: 1, removeOnComplete: true, removeOnFail: 10 };
        await this.queue.upsertJobScheduler(
            JOBS.heartbeat,
            { every: HEARTBEAT_EVERY_MS },
            { name: JOBS.heartbeat, opts },
        );
        await this.queue.add(JOBS.heartbeat, {}, opts);
    }

    async process(job: Job): Promise<void> {
        if (job.name !== JOBS.heartbeat)
            throw new Error(`Unknown maintenance job: ${job.name}`);
        await this.redis.set(
            heartbeatKey(this.redisConfig.prefix),
            new Date().toISOString(),
            'EX',
            HEARTBEAT_TTL_SECONDS,
        );
    }
}
