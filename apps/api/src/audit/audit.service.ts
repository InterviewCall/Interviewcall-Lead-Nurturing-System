import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import type { Prisma } from '@app/prisma';

export interface AuditEntry {
    /** Null for something the system did on its own. */
    userId: number | null;
    /** What happened, as "thing.verb": "lead.create", "import.confirm". */
    action: string;
    entity: string;
    entityId: number | null;
    detail?: Prisma.InputJsonValue;
    ip?: string | null;
}

/** Who did what. A failure to write the record is logged and never undoes what the person just did. */
@Injectable()
export class AuditService {
    private readonly logger = new Logger(AuditService.name);

    constructor(private readonly db: DatabaseService) {}

    async record(entry: AuditEntry): Promise<void> {
        try {
            await this.db.auditLog.create({
                data: {
                    userId: entry.userId,
                    action: entry.action,
                    entity: entry.entity,
                    entityId:
                        entry.entityId === null ? null : String(entry.entityId),
                    detail: entry.detail,
                    ip: entry.ip ?? null,
                },
            });
        } catch (error) {
            this.logger.error(
                `Could not record ${entry.action} on ${entry.entity} ${entry.entityId}: ${(error as Error).message}`,
            );
        }
    }
}
