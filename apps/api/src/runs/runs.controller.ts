import {
    Body,
    Controller,
    Get,
    HttpCode,
    Param,
    ParseIntPipe,
    Post,
    Query,
    Req,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@app/prisma';
import type { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import {
    ApiZodBody,
    ApiZodQuery,
    ApiZodResponse,
} from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import {
    createRunResponseSchema,
    createRunSchema,
    leadTimelineResponseSchema,
    listRunLeadsQuerySchema,
    listRunsQuerySchema,
    previewRunSchema,
    runDetailResponseSchema,
    runLeadPageResponseSchema,
    runOptionsResponseSchema,
    runPageResponseSchema,
    runPlanResponseSchema,
    runResponseSchema,
    stopLeadResponseSchema,
} from './runs.schemas.js';
import { RunsService, type RunOptions } from './runs.service.js';
import type {
    CreateRunInput,
    ListRunLeadsQuery,
    ListRunsQuery,
    RunDetail,
    RunInput,
    RunLeadRow,
    RunPlanView,
    RunSummary,
    TimelineEnrollment,
} from './types/run.types.js';

const runners = [UserRole.ADMIN, UserRole.OPERATOR];

@ApiTags('runs')
@ApiCookieAuth()
@Controller('runs')
export class RunsController {
    constructor(private readonly runs: RunsService) {}

    @Get('options')
    @ApiOperation({
        summary:
            'What a run may be given: whether the test clock is on, the send window and the size limit',
    })
    @ApiZodResponse(200, runOptionsResponseSchema)
    options(): RunOptions {
        return this.runs.options();
    }

    @Get()
    @ApiOperation({ summary: 'Runs, newest first' })
    @ApiZodQuery(listRunsQuerySchema)
    @ApiZodResponse(200, runPageResponseSchema)
    list(
        @Query(new ZodValidationPipe(listRunsQuerySchema))
        query: ListRunsQuery,
    ): Promise<Page<RunSummary>> {
        return this.runs.list(query);
    }

    @Post('preview')
    @HttpCode(200)
    @Roles(...runners)
    @ApiOperation({
        summary:
            'What starting a run would do: who goes in, who is left out and why, and what is sent when. Nothing is saved or sent.',
    })
    @ApiZodBody(previewRunSchema)
    @ApiZodResponse(200, runPlanResponseSchema)
    preview(
        @Body(new ZodValidationPipe(previewRunSchema)) dto: RunInput,
    ): Promise<RunPlanView> {
        return this.runs.preview(dto);
    }

    @Post()
    @Roles(...runners)
    @ApiOperation({
        summary:
            'Start a run: put the leads of a confirmed upload (or leads picked one by one) into a sequence. Day 0 goes out at the next opening of the send window.',
    })
    @ApiZodBody(createRunSchema)
    @ApiZodResponse(201, createRunResponseSchema)
    create(
        @Body(new ZodValidationPipe(createRunSchema)) dto: CreateRunInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<{ run: RunSummary; plan: RunPlanView }> {
        return this.runs.create(dto, actor, clientIp(req));
    }

    @Get(':id')
    @ApiOperation({
        summary: 'One run with its day-by-day grid of message counts',
    })
    @ApiZodResponse(200, runDetailResponseSchema)
    get(@Param('id', ParseIntPipe) id: number): Promise<RunDetail> {
        return this.runs.get(id);
    }

    @Get(':id/leads')
    @ApiOperation({ summary: 'The leads in a run and how far each has got' })
    @ApiZodQuery(listRunLeadsQuerySchema)
    @ApiZodResponse(200, runLeadPageResponseSchema)
    leads(
        @Param('id', ParseIntPipe) id: number,
        @Query(new ZodValidationPipe(listRunLeadsQuerySchema))
        query: ListRunLeadsQuery,
    ): Promise<Page<RunLeadRow>> {
        return this.runs.leads(id, query);
    }

    @Post(':id/pause')
    @HttpCode(200)
    @Roles(...runners)
    @ApiOperation({
        summary: 'Stop sending until the run is resumed',
    })
    @ApiZodResponse(200, runResponseSchema)
    pause(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<RunSummary> {
        return this.runs.pause(id, actor, clientIp(req));
    }

    @Post(':id/resume')
    @HttpCode(200)
    @Roles(...runners)
    @ApiOperation({
        summary:
            'Carry on. What is still to send moves later by as long as the run was paused.',
    })
    @ApiZodResponse(200, runResponseSchema)
    resume(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<RunSummary> {
        return this.runs.resume(id, actor, clientIp(req));
    }

    @Post(':id/cancel')
    @HttpCode(200)
    @Roles(...runners)
    @ApiOperation({
        summary:
            'End the run for good: everything not yet sent is cancelled and its leads are free for another run',
    })
    @ApiZodResponse(200, runResponseSchema)
    cancel(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<RunSummary> {
        return this.runs.cancel(id, actor, clientIp(req));
    }
}

/** What happens to one lead: their messages and stopping them. Lives under /leads, with the lead. */
@ApiTags('leads')
@ApiCookieAuth()
@Controller('leads')
export class LeadRunsController {
    constructor(private readonly runs: RunsService) {}

    @Get(':id/timeline')
    @ApiOperation({
        summary: 'Every message scheduled or sent to this lead, run by run',
    })
    @ApiZodResponse(200, leadTimelineResponseSchema)
    timeline(
        @Param('id', ParseIntPipe) id: number,
    ): Promise<TimelineEnrollment[]> {
        return this.runs.timeline(id);
    }

    @Post(':id/stop')
    @HttpCode(200)
    @Roles(...runners)
    @ApiOperation({
        summary:
            'Take the lead out of every run they are in. What was not yet sent is cancelled.',
    })
    @ApiZodResponse(200, stopLeadResponseSchema)
    stop(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<{ stopped: number; cancelledMessages: number }> {
        return this.runs.stopLead(id, actor, clientIp(req));
    }
}
