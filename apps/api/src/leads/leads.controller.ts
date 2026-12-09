import {
    Body,
    Controller,
    Get,
    Param,
    ParseIntPipe,
    Post,
    Query,
    Req,
    Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import {
    ApiZodBody,
    ApiZodQuery,
    ApiZodResponse,
} from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import { toLeadResponse } from './lead-response.js';
import {
    createLeadResponseSchema,
    createLeadSchema,
    leadPageResponseSchema,
    leadResponseSchema,
    listLeadsQuerySchema,
} from './leads.schemas.js';
import { LeadsService } from './leads.service.js';
import type {
    CreateLeadInput,
    ListLeadsQuery,
} from './types/lead-input.types.js';
import type { CreateLeadResponse, LeadResponse } from './types/lead.types.js';

@ApiTags('leads')
@ApiCookieAuth()
@Controller('leads')
export class LeadsController {
    constructor(private readonly leads: LeadsService) {}

    @Post()
    @ApiOperation({
        summary:
            'Add one lead. An email that is already a lead has its details updated (200) instead of being added (201).',
    })
    @ApiZodBody(createLeadSchema)
    @ApiZodResponse(201, createLeadResponseSchema, 'Added')
    @ApiZodResponse(
        200,
        createLeadResponseSchema,
        'The email was already a lead',
    )
    async create(
        @Body(new ZodValidationPipe(createLeadSchema)) dto: CreateLeadInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
        @Res({ passthrough: true }) res: Response,
    ): Promise<CreateLeadResponse> {
        const result = await this.leads.create(dto, actor, clientIp(req));
        if (result.outcome !== 'NEW') res.status(200);
        return {
            outcome: result.outcome,
            lead: toLeadResponse(result.lead, result.activeRun),
            warnings: result.warnings,
            doNotContact: result.doNotContact,
        };
    }

    @Get()
    @ApiOperation({ summary: 'Find leads, newest first' })
    @ApiZodQuery(listLeadsQuerySchema)
    @ApiZodResponse(200, leadPageResponseSchema)
    async list(
        @Query(new ZodValidationPipe(listLeadsQuerySchema))
        query: ListLeadsQuery,
    ): Promise<Page<LeadResponse>> {
        const { activeRunIds, items, ...page } = await this.leads.list(query);
        return {
            ...page,
            items: items.map((lead) =>
                toLeadResponse(lead, activeRunIds.has(lead.id)),
            ),
        };
    }

    @Get(':id')
    @ApiZodResponse(200, leadResponseSchema)
    async get(@Param('id', ParseIntPipe) id: number): Promise<LeadResponse> {
        const { lead, activeRun } = await this.leads.get(id);
        return toLeadResponse(lead, activeRun);
    }
}
