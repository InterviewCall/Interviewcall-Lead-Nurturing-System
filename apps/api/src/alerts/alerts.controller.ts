import { Controller, Get } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiZodResponse } from '../common/zod/zod-swagger.js';
import { AlertsService } from './alerts.service.js';
import type { Alert } from './types/alert.types.js';

const alertsResponseSchema = z.object({
    alerts: z.array(
        z.object({
            key: z.string(),
            severity: z.enum(['critical', 'warning', 'info']),
            title: z.string(),
            detail: z.string(),
            count: z.number().int().optional(),
            link: z.string().optional(),
        }),
    ),
});

@ApiTags('alerts')
@ApiCookieAuth()
@Controller('alerts')
export class AlertsController {
    constructor(private readonly alerts: AlertsService) {}

    @Get()
    @ApiOperation({
        summary:
            'What needs attention now: a silent worker, late or stuck messages, failure spikes, bounce and spam rates',
    })
    @ApiZodResponse(200, alertsResponseSchema)
    async list(): Promise<{ alerts: Alert[] }> {
        return { alerts: await this.alerts.current() };
    }
}
