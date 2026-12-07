import { bool, int, type Env } from '../env/env.js';

export interface RedisConfig {
    host: string;
    port: number;
    username: string | undefined;
    password: string | undefined;
    db: number;
    tls: boolean;
    /** Namespaces every key, so the queues can share a Redis with other services without mixing. */
    prefix: string;
}

export function loadRedisConfig(env: Env = process.env): RedisConfig {
    const prefix = env.QUEUE_PREFIX || 'lead-nurture';
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(prefix)) {
        throw new Error(
            `QUEUE_PREFIX may only use letters, digits, - and _, got: ${prefix}`,
        );
    }
    return {
        host: env.REDIS_HOST || 'localhost',
        port: int(env, 'REDIS_PORT', 6379, 1, 65535),
        username: env.REDIS_USERNAME || undefined,
        password: env.REDIS_PASSWORD || undefined,
        db: int(env, 'REDIS_DB', 0, 0, 15),
        tls: bool(env, 'REDIS_TLS', false),
        prefix,
    };
}

/** Connection options in the shape both ioredis and BullMQ accept. */
export function redisConnection(config: RedisConfig) {
    return {
        host: config.host,
        port: config.port,
        username: config.username,
        password: config.password,
        db: config.db,
        tls: config.tls ? {} : undefined,
    };
}
