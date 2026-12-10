import {
    Body,
    Controller,
    Get,
    Param,
    ParseIntPipe,
    Patch,
    Post,
    Req,
} from '@nestjs/common';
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
    updateLeadSourceSchema,
} from './lead-sources.schemas.js';
import { LeadSourcesService } from './lead-sources.service.js';
import type {
    CreateLeadSourceInput,
    LeadSourceRecord,
    UpdateLeadSourceInput,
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

    @Patch(':id')
    @Roles(UserRole.ADMIN)
    @ApiOperation({
        summary: 'Rename a lead source, change its footer, or switch it on or off',
    })
    @ApiZodBody(updateLeadSourceSchema)
    @ApiZodResponse(200, leadSourceResponseSchema)
    update(
        @Param('id', ParseIntPipe) id: number,
        @Body(new ZodValidationPipe(updateLeadSourceSchema))
        dto: UpdateLeadSourceInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<LeadSourceRecord> {
        return this.sources.update(id, dto, actor, clientIp(req));
    }
}
