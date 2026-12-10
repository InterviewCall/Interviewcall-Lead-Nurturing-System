import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseIntPipe,
    Patch,
    Post,
    Query,
    Req,
    Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { UserRole } from '@app/prisma';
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
import { toLeadResponse } from './lead-response.js';
import {
    createLeadResponseSchema,
    createLeadSchema,
    leadPageResponseSchema,
    leadResponseSchema,
    listLeadsQuerySchema,
    updateLeadResponseSchema,
    updateLeadSchema,
} from './leads.schemas.js';
import { LeadsService } from './leads.service.js';
import type {
    CreateLeadInput,
    ListLeadsQuery,
    UpdateLeadInput,
} from './types/lead-input.types.js';
import type {
    CreateLeadResponse,
    LeadResponse,
    UpdateLeadResponse,
} from './types/lead.types.js';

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

    @Patch(':id')
    @ApiOperation({
        summary:
            'Edit a lead. Only the fields sent change; null clears an optional one. A value that cannot be used is refused.',
    })
    @ApiZodBody(updateLeadSchema)
    @ApiZodResponse(200, updateLeadResponseSchema)
    async update(
        @Param('id', ParseIntPipe) id: number,
        @Body(new ZodValidationPipe(updateLeadSchema)) dto: UpdateLeadInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<UpdateLeadResponse> {
        const result = await this.leads.update(id, dto, actor, clientIp(req));
        return {
            lead: toLeadResponse(result.lead, result.activeRun),
            changed: result.changed,
            warnings: result.warnings,
            doNotContact: result.doNotContact,
        };
    }

    @Delete(':id')
    @Roles(UserRole.ADMIN)
    @HttpCode(204)
    @ApiOperation({
        summary:
            'Remove a lead with their runs, messages and delivery reports. Refused while they are in a run that is still going. A do-not-contact entry stays.',
    })
    async remove(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.leads.remove(id, actor, clientIp(req));
    }
}
