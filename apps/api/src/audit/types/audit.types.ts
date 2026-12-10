import type { Prisma } from '@app/prisma';

export interface AuditFilter {
    action?: string | undefined;
    entity?: string | undefined;
    userId?: number | undefined;
    /** Matches the action, the entity id or the person's name or email. */
    q?: string | undefined;
    from?: Date | undefined;
    /** Exclusive. */
    to?: Date | undefined;
}

export interface ListAuditQuery extends AuditFilter {
    page: number;
    pageSize: number;
}

export interface AuditRow {
    id: number;
    createdAt: Date;
    action: string;
    entity: string;
    entityId: string | null;
    detail: Prisma.JsonValue | null;
    ip: string | null;
    user: { id: number; fullName: string; email: string } | null;
}
