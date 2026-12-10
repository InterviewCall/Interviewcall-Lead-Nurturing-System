import {
    Body,
    Controller,
    Delete,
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
    addSuppressionResponseSchema,
    addSuppressionSchema,
    listSuppressionsQuerySchema,
    suppressionPageResponseSchema,
} from './suppressions.schemas.js';
import { SuppressionsService } from './suppressions.service.js';
import type {
    AddSuppressionInput,
    AddSuppressionResult,
    ListSuppressionsQuery,
    SuppressionView,
} from './types/compliance.types.js';

@ApiTags('do-not-contact')
@ApiCookieAuth()
@Controller('suppressions')
export class SuppressionsController {
    constructor(private readonly suppressions: SuppressionsService) {}

    @Get()
    @ApiOperation({ summary: 'The do-not-contact list, newest first' })
    @ApiZodQuery(listSuppressionsQuerySchema)
    @ApiZodResponse(200, suppressionPageResponseSchema)
    list(
        @Query(new ZodValidationPipe(listSuppressionsQuerySchema))
        query: ListSuppressionsQuery,
    ): Promise<Page<SuppressionView>> {
        return this.suppressions.list(query);
    }

    @Post()
    @HttpCode(200)
    @Roles(UserRole.ADMIN, UserRole.OPERATOR)
    @ApiOperation({
        summary:
            'Add an email address or phone number. Anything not yet sent to it is cancelled.',
    })
    @ApiZodBody(addSuppressionSchema)
    @ApiZodResponse(200, addSuppressionResponseSchema)
    add(
        @Body(new ZodValidationPipe(addSuppressionSchema))
        body: AddSuppressionInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<AddSuppressionResult> {
        return this.suppressions.add(body, actor, clientIp(req));
    }

    @Delete(':id')
    @HttpCode(204)
    @Roles(UserRole.ADMIN)
    @ApiOperation({
        summary:
            'Take an entry off the list, so the address can be contacted again. Admins only.',
    })
    async remove(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.suppressions.remove(id, actor, clientIp(req));
    }
}
