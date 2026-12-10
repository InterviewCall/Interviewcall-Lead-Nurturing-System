import {
    Body,
    Controller,
    Get,
    HttpCode,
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
    listMessagesQuerySchema,
    messagePageResponseSchema,
    reasonsQuerySchema,
    reasonsResponseSchema,
    retryResponseSchema,
    retrySchema,
} from './messages.schemas.js';
import { MessagesService } from './messages.service.js';
import type {
    FailureReason,
    ListMessagesQuery,
    MessageFilter,
    MessageRow,
    RetryRequest,
    RetryResult,
} from './types/message.types.js';

@ApiTags('failures')
@ApiCookieAuth()
@Controller('messages')
export class MessagesController {
    constructor(private readonly messages: MessagesService) {}

    @Get()
    @ApiOperation({
        summary:
            'Messages that failed, may not have gone out, or bounced, most recent first',
    })
    @ApiZodQuery(listMessagesQuerySchema)
    @ApiZodResponse(200, messagePageResponseSchema)
    list(
        @Query(new ZodValidationPipe(listMessagesQuerySchema))
        query: ListMessagesQuery,
    ): Promise<Page<MessageRow>> {
        return this.messages.list(query);
    }

    @Get('reasons')
    @ApiOperation({
        summary: 'The reasons behind those messages, most common first',
    })
    @ApiZodQuery(reasonsQuerySchema)
    @ApiZodResponse(200, reasonsResponseSchema)
    reasons(
        @Query(new ZodValidationPipe(reasonsQuerySchema))
        query: Pick<MessageFilter, 'status' | 'channel' | 'runId'>,
    ): Promise<FailureReason[]> {
        return this.messages.reasons(query);
    }

    @Post('retry')
    @HttpCode(200)
    @Roles(UserRole.ADMIN, UserRole.OPERATOR)
    @ApiOperation({
        summary:
            'Send failed messages again. Skips what cannot be sent and says why.',
    })
    @ApiZodBody(retrySchema)
    @ApiZodResponse(200, retryResponseSchema)
    retry(
        @Body(new ZodValidationPipe(retrySchema))
        body: RetryRequest & { ids?: number[]; filter?: MessageFilter },
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<RetryResult> {
        const request: RetryRequest = body.ids
            ? { ids: body.ids, confirmUnknown: body.confirmUnknown }
            : { filter: body.filter!, confirmUnknown: body.confirmUnknown };
        return this.messages.retry(request, actor, clientIp(req));
    }
}
