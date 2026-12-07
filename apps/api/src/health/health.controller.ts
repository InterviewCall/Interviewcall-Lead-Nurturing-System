import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator.js';
import { HealthRepository } from './health.repository.js';
import type { HealthResponse } from './types/health.types.js';

@ApiTags('health')
@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
    constructor(private readonly health: HealthRepository) {}

    @Get()
    @ApiOperation({
        summary:
            'Database and Redis check, plus when the worker last reported in',
        description:
            '503 when the database or Redis is unreachable. A quiet worker is reported as "down" but does not ' +
            'fail the check, because restarting the API would not help.',
    })
    async check(): Promise<HealthResponse> {
        const [database, worker] = await Promise.allSettled([
            this.health.pingDatabase(),
            this.health.workerLastSeenAt(),
        ]);
        if (database.status === 'rejected')
            throw new ServiceUnavailableException('Database unreachable');
        if (worker.status === 'rejected')
            throw new ServiceUnavailableException('Redis unreachable');
        const lastSeenAt = worker.value;
        return {
            status: 'ok',
            worker: { status: lastSeenAt ? 'up' : 'down', lastSeenAt },
        };
    }
}
