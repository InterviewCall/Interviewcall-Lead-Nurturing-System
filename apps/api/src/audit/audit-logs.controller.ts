import { Controller, Get, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@app/prisma';
import { Roles } from '../common/decorators/roles.decorator.js';
import type { Page } from '../common/types/pagination.types.js';
import { ApiZodQuery, ApiZodResponse } from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import { AuditLogRepository, startOfIstDay } from './audit-log.repository.js';
import {
    auditOptionsResponseSchema,
    auditPageResponseSchema,
    listAuditQuerySchema,
} from './audit-logs.schemas.js';
import type { AuditRow, ListAuditQuery } from './types/audit.types.js';

const DAY_MS = 24 * 3600_000;

/** The raw text of the query, before from and to become instants. */
type RawAuditQuery = Omit<ListAuditQuery, 'from' | 'to'> & {
    from?: string;
    to?: string;
};

/** The dates the query holds are India (IST) days; the filter wants instants. */
export function auditRange(query: {
    from?: string | undefined;
    to?: string | undefined;
}): { from?: Date; to?: Date } {
    return {
        ...(query.from && { from: startOfIstDay(query.from) }),
        ...(query.to && { to: new Date(startOfIstDay(query.to).getTime() + DAY_MS) }),
    };
}

@ApiTags('audit')
@ApiCookieAuth()
@Roles(UserRole.ADMIN)
@Controller('audit-logs')
export class AuditLogsController {
    constructor(private readonly audit: AuditLogRepository) {}

    @Get()
    @ApiOperation({
        summary:
            'Who did what, most recent first. Admins only. Records are only ever added.',
    })
    @ApiZodQuery(listAuditQuerySchema)
    @ApiZodResponse(200, auditPageResponseSchema)
    async list(
        @Query(new ZodValidationPipe(listAuditQuerySchema))
        query: RawAuditQuery,
    ): Promise<Page<AuditRow>> {
        const { from, to, ...rest } = query;
        const { items, total } = await this.audit.page({
            ...rest,
            ...auditRange({ from, to }),
        });
        return { items, total, page: query.page, pageSize: query.pageSize };
    }

    @Get('options')
    @ApiOperation({
        summary: 'The actions and record types seen so far, for the filters',
    })
    @ApiZodResponse(200, auditOptionsResponseSchema)
    options(): Promise<{ actions: string[]; entities: string[] }> {
        return this.audit.options();
    }
}
