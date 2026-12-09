import { ConflictException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import {
    LeadSourceNameTakenError,
    LeadSourceRepository,
} from './lead-source.repository.js';
import type {
    CreateLeadSourceInput,
    LeadSourceRecord,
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
}
