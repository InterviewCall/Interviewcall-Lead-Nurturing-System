import { Controller, Get, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiZodQuery, ApiZodResponse } from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import { reportQuerySchema, reportSummaryResponseSchema } from './reports.schemas.js';
import { ReportsService } from './reports.service.js';
import type { ReportSummary } from './types/report.types.js';

@ApiTags('reports')
@ApiCookieAuth()
@Controller('reports')
export class ReportsController {
    constructor(private readonly reports: ReportsService) {}

    @Get('summary')
    @ApiOperation({
        summary:
            'Totals, a row per day, how each recent run did, and why leads stopped, for the last few days',
    })
    @ApiZodQuery(reportQuerySchema)
    @ApiZodResponse(200, reportSummaryResponseSchema)
    summary(
        @Query(new ZodValidationPipe(reportQuerySchema))
        query: { days: number },
    ): Promise<ReportSummary> {
        return this.reports.summary(query.days);
    }
}
