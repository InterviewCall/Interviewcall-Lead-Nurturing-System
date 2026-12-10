import {
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import {
    LeadSourceNameTakenError,
    LeadSourceRepository,
} from './lead-source.repository.js';
import type {
    CreateLeadSourceInput,
    LeadSourceRecord,
    UpdateLeadSourceInput,
} from './types/lead-source.types.js';

@Injectable()
export class LeadSourcesService {
    constructor(
        private readonly sources: LeadSourceRepository,
        private readonly audit: AuditService,
    ) {}

    list(): Promise<LeadSourceRecord[]> {
        return this.sources.findAll();
    }

    async create(
        dto: CreateLeadSourceInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<LeadSourceRecord> {
        try {
            const source = await this.sources.create(dto);
            await this.audit.record({
                userId: actor.id,
                action: 'lead_source.create',
                entity: 'lead_source',
                entityId: source.id,
                detail: { name: source.name },
                ip,
            });
            return source;
        } catch (error) {
            if (error instanceof LeadSourceNameTakenError) {
                throw new ConflictException(
                    'A lead source with this name already exists',
                );
            }
            throw error;
        }
    }

    /** Renames a source, changes its footer or switches it on or off. Only the fields sent change. */
    async update(
        id: number,
        dto: UpdateLeadSourceInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<LeadSourceRecord> {
        let source: LeadSourceRecord | null;
        try {
            source = await this.sources.update(id, dto);
        } catch (error) {
            if (error instanceof LeadSourceNameTakenError) {
                throw new ConflictException(
                    'A lead source with this name already exists',
                );
            }
            throw error;
        }
        if (!source) throw new NotFoundException('Lead source not found');
        await this.audit.record({
            userId: actor.id,
            action: 'lead_source.update',
            entity: 'lead_source',
            entityId: source.id,
            detail: { fields: Object.keys(dto) },
            ip,
        });
        return source;
    }
}
