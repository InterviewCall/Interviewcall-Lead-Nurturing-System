import { Inject, Injectable } from '@nestjs/common';
import { REDIS, REDIS_CONFIG, type RedisConfig } from '@app/common';
import { heartbeatKey } from '@app/contracts';
import { DatabaseService } from '@app/database';
import type { Redis } from 'ioredis';

@Injectable()
export class HealthRepository {
    constructor(
        private readonly db: DatabaseService,
        @Inject(REDIS) private readonly redis: Redis,
        @Inject(REDIS_CONFIG) private readonly redisConfig: RedisConfig,
    ) {}

    /** Throws if the database cannot answer. */
    async pingDatabase(): Promise<void> {
        await this.db.$queryRaw`SELECT 1`;
    }

    /** Throws if Redis cannot answer. Resolves with the time of the worker's last heartbeat, if there is one. */
    async workerLastSeenAt(): Promise<string | null> {
        return this.redis.get(heartbeatKey(this.redisConfig.prefix));
    }
}
