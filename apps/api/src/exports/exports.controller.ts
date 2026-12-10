import {
    Controller,
    Get,
    Param,
    ParseIntPipe,
    Query,
    Req,
    Res,
} from '@nestjs/common';
import {
    ApiCookieAuth,
    ApiOperation,
    ApiProduces,
    ApiTags,
} from '@nestjs/swagger';
import { UserRole } from '@app/prisma';
import type { Request, Response } from 'express';
import { auditRange } from '../audit/audit-logs.controller.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import { ApiZodQuery } from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import type { ListSuppressionsQuery } from '../compliance/types/compliance.types.js';
import type { MessageFilter } from '../messages/types/message.types.js';
import { streamCsv, type CsvExport } from './csv-export.js';
import {
    exportAuditQuerySchema,
    exportDeliveryQuerySchema,
    exportLeadsQuerySchema,
    exportMessagesQuerySchema,
    exportSuppressionsQuerySchema,
} from './exports.schemas.js';
import { ExportsService } from './exports.service.js';

/**
 * Lists as CSV files. Admins only, because a file takes people's details out of the system, and every
 * download is written to the audit log. Each takes the same filters as the list it matches.
 */
@ApiTags('exports')
@ApiCookieAuth()
@Roles(UserRole.ADMIN)
@Controller('exports')
export class ExportsController {
    constructor(private readonly exports: ExportsService) {}

    private async send(
        kind: string,
        file: CsvExport,
        res: Response,
        actor: AuthUser,
        req: Request,
    ): Promise<void> {
        await this.exports.record(kind, file, actor, clientIp(req));
        await streamCsv(res, file);
    }

    @Get('runs/:id')
    @ApiOperation({
        summary:
            'Every message of one run, with its status and times, as a CSV',
    })
    @ApiProduces('text/csv')
    async run(
        @Param('id', ParseIntPipe) id: number,
        @Res() res: Response,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.send('run', await this.exports.run(id), res, actor, req);
    }

    @Get('messages')
    @ApiOperation({
        summary:
            'The failures list (failed, unclear, bounced or marked as spam) as a CSV',
    })
    @ApiZodQuery(exportMessagesQuerySchema)
    @ApiProduces('text/csv')
    async messages(
        @Query(new ZodValidationPipe(exportMessagesQuerySchema))
        query: MessageFilter,
        @Res() res: Response,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.send('messages', await this.exports.messages(query), res, actor, req);
    }

    @Get('leads')
    @ApiOperation({ summary: 'Leads as a CSV' })
    @ApiZodQuery(exportLeadsQuerySchema)
    @ApiProduces('text/csv')
    async leads(
        @Query(new ZodValidationPipe(exportLeadsQuerySchema))
        query: { q?: string; sourceId?: number },
        @Res() res: Response,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.send('leads', await this.exports.leads(query), res, actor, req);
    }

    @Get('do-not-contact')
    @ApiOperation({ summary: 'The do-not-contact list as a CSV' })
    @ApiZodQuery(exportSuppressionsQuerySchema)
    @ApiProduces('text/csv')
    async doNotContact(
        @Query(new ZodValidationPipe(exportSuppressionsQuerySchema))
        query: Pick<ListSuppressionsQuery, 'reason' | 'channel' | 'q'>,
        @Res() res: Response,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.send(
            'do-not-contact',
            await this.exports.doNotContact(query),
            res,
            actor,
            req,
        );
    }

    @Get('audit')
    @ApiOperation({ summary: 'The activity log as a CSV' })
    @ApiZodQuery(exportAuditQuerySchema)
    @ApiProduces('text/csv')
    async audit(
        @Query(new ZodValidationPipe(exportAuditQuerySchema))
        query: {
            action?: string;
            entity?: string;
            userId?: number;
            q?: string;
            from?: string;
            to?: string;
        },
        @Res() res: Response,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        const { from, to, ...rest } = query;
        await this.send(
            'audit',
            await this.exports.auditLog({ ...rest, ...auditRange({ from, to }) }),
            res,
            actor,
            req,
        );
    }

    @Get('delivery')
    @ApiOperation({
        summary:
            'Sent, delivered, opened, bounced and failed for each day and channel, as a CSV',
    })
    @ApiZodQuery(exportDeliveryQuerySchema)
    @ApiProduces('text/csv')
    async delivery(
        @Query(new ZodValidationPipe(exportDeliveryQuerySchema))
        query: { days: number },
        @Res() res: Response,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<void> {
        await this.send('delivery', await this.exports.delivery(query.days), res, actor, req);
    }
}
