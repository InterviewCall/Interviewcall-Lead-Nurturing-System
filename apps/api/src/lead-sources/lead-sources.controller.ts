import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@app/prisma';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import { ApiZodBody, ApiZodResponse } from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import {
    createLeadSourceSchema,
    leadSourceResponseSchema,
} from './lead-sources.schemas.js';
import { LeadSourcesService } from './lead-sources.service.js';
import type {
    CreateLeadSourceInput,
    LeadSourceRecord,
} from './types/lead-source.types.js';

@ApiTags('lead sources')
@ApiCookieAuth()
@Controller('lead-sources')
export class LeadSourcesController {
    constructor(private readonly sources: LeadSourcesService) {}

    @Get()
    @ApiOperation({ summary: 'Where leads can come from' })
    @ApiZodResponse(200, z.array(leadSourceResponseSchema))
    list(): Promise<LeadSourceRecord[]> {
        return this.sources.list();
    }

    @Post()
    @Roles(UserRole.ADMIN)
    @ApiOperation({ summary: 'Add a place leads come from' })
    @ApiZodBody(createLeadSourceSchema)
    @ApiZodResponse(201, leadSourceResponseSchema)
    create(
        @Body(new ZodValidationPipe(createLeadSourceSchema))
        dto: CreateLeadSourceInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<LeadSourceRecord> {
        return this.sources.create(dto, actor, clientIp(req));
    }
}
