import { Global, Logger, Module } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { DEFAULT_JOB_OPTIONS, QUEUE_NAMES } from '@app/contracts';
import type { Queue } from 'bullmq';
import { throttledErrorReporter } from '../redis/error-report.js';
import { loadRedisConfig, redisConnection } from '../redis/redis.config.js';

const queues = BullModule.registerQueue(
    ...QUEUE_NAMES.map((name) => ({ name })),
);

/** Without a listener BullMQ prints a full stack trace for every failed reconnect of every queue. */
const queueErrorLogging = {
    provide: Symbol('QUEUE_ERROR_LOGGING'),
    inject: QUEUE_NAMES.map((name) => getQueueToken(name)),
    useFactory: (...registered: Queue[]) => {
        const logger = new Logger('Queues');
        const onError = throttledErrorReporter((message) =>
            logger.warn(message),
        );
        for (const queue of registered) queue.on('error', onError);
    },
};

/**
 * Registers every queue in one place, so services can never disagree about names, prefix or retry rules.
 * Global, so any processor can inject any queue.
 */
@Global()
@Module({
    imports: [
        BullModule.forRootAsync({
            useFactory: () => {
                const config = loadRedisConfig();
                return {
                    prefix: config.prefix,
                    defaultJobOptions: DEFAULT_JOB_OPTIONS,
                    connection: redisConnection(config),
                };
            },
        }),
        queues,
    ],
    providers: [queueErrorLogging],
    exports: [queues],
})
export class QueuesModule {}
