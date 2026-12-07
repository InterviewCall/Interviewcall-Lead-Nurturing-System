import {
    Global,
    Inject,
    Logger,
    Module,
    OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { throttledErrorReporter } from './error-report.js';
import {
    loadRedisConfig,
    redisConnection,
    type RedisConfig,
} from './redis.config.js';

export const REDIS_CONFIG = Symbol('REDIS_CONFIG');
export const REDIS = Symbol('REDIS');

/** A plain Redis client for health checks and the worker heartbeat. Queues open their own connections. */
@Global()
@Module({
    providers: [
        { provide: REDIS_CONFIG, useFactory: () => loadRedisConfig() },
        {
            provide: REDIS,
            inject: [REDIS_CONFIG],
            useFactory: (config: RedisConfig) => {
                // Fail fast: a health check must answer "down", not wait for Redis to return.
                const client = new Redis({
                    ...redisConnection(config),
                    maxRetriesPerRequest: 1,
                    enableOfflineQueue: false,
                    commandTimeout: 2000,
                });
                const logger = new Logger('Redis');
                client.on(
                    'error',
                    throttledErrorReporter((message) => logger.warn(message)),
                );
                return client;
            },
        },
    ],
    exports: [REDIS_CONFIG, REDIS],
})
export class RedisModule implements OnApplicationShutdown {
    constructor(@Inject(REDIS) private readonly client: Redis) {}

    onApplicationShutdown(): void {
        this.client.disconnect();
    }
}
