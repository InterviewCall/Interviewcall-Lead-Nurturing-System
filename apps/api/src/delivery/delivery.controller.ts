import { Controller, Get, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiZodQuery, ApiZodResponse } from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import {
    deliverySummaryQuerySchema,
    deliverySummaryResponseSchema,
} from './delivery.schemas.js';
import { DeliveryService, type DeliverySummary } from './delivery.service.js';

@ApiTags('delivery')
@ApiCookieAuth()
@Controller('delivery')
export class DeliveryController {
    constructor(private readonly delivery: DeliveryService) {}

    @Get('summary')
    @ApiOperation({
        summary:
            'How many messages were sent, delivered, opened, bounced and failed, per channel',
    })
    @ApiZodQuery(deliverySummaryQuerySchema)
    @ApiZodResponse(200, deliverySummaryResponseSchema)
    summary(
        @Query(new ZodValidationPipe(deliverySummaryQuerySchema))
        query: { days?: number },
    ): Promise<DeliverySummary> {
        return this.delivery.summary(query.days);
    }
}
