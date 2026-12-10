import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Prisma } from '@app/prisma';
import type {
    AuditFilter,
    AuditRow,
    ListAuditQuery,
} from './types/audit.types.js';

const IST_OFFSET_MS = 330 * 60 * 1000;

/** The start of an India (IST) calendar day, as an instant. */
export const startOfIstDay = (day: string): Date =>
    new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);

const select = {
    id: true,
    createdAt: true,
    action: true,
    entity: true,
    entityId: true,
    detail: true,
    ip: true,
    user: { select: { id: true, fullName: true, email: true } },
} satisfies Prisma.AuditLogSelect;

/** The records a filter picks. Shared with the export, so a list and its file agree. */
export function auditWhere(filter: AuditFilter): Prisma.AuditLogWhereInput {
    return {
        ...(filter.action && { action: filter.action }),
        ...(filter.entity && { entity: filter.entity }),
        ...(filter.userId && { userId: filter.userId }),
        ...((filter.from || filter.to) && {
            createdAt: {
                ...(filter.from && { gte: filter.from }),
                ...(filter.to && { lt: filter.to }),
            },
        }),
        ...(filter.q && {
            OR: [
                { action: { contains: filter.q } },
                { entityId: { equals: filter.q } },
                { user: { fullName: { contains: filter.q } } },
                { user: { email: { contains: filter.q } } },
            ],
        }),
    };
}

export const AUDIT_SELECT = select;

@Injectable()
export class AuditLogRepository {
    constructor(private readonly db: DatabaseService) {}

    async page(
        query: ListAuditQuery,
    ): Promise<{ items: AuditRow[]; total: number }> {
        const where = auditWhere(query);
        const [items, total] = await this.db.$transaction([
            this.db.auditLog.findMany({
                where,
                select,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                skip: (query.page - 1) * query.pageSize,
                take: query.pageSize,
            }),
            this.db.auditLog.count({ where }),
        ]);
        return { items, total };
    }

    /** What the filter boxes offer: every action and record type that has been written. */
    async options(): Promise<{ actions: string[]; entities: string[] }> {
        const [actions, entities] = await Promise.all([
            this.db.auditLog.findMany({
                distinct: ['action'],
                select: { action: true },
                orderBy: { action: 'asc' },
            }),
            this.db.auditLog.findMany({
                distinct: ['entity'],
                select: { entity: true },
                orderBy: { entity: 'asc' },
            }),
        ]);
        return {
            actions: actions.map((row) => row.action),
            entities: entities.map((row) => row.entity),
        };
    }
}
