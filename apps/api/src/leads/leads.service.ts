import {
    BadRequestException,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { Channel } from '@app/prisma';
import { leadChanges, parseLeadInput } from '@app/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import { LeadSourceRepository } from '../lead-sources/lead-source.repository.js';
import { LeadEmailTakenError, LeadRepository } from './lead.repository.js';
import type {
    CreateLeadInput,
    ListLeadsQuery,
} from './types/lead-input.types.js';
import type {
    CreateLeadResult,
    LeadOutcome,
    LeadRecord,
} from './types/lead.types.js';

/** The same body the validation pipe sends, so a form handles both the same way. */
function validationFailed(errors: { path: string; message: string }[]) {
    return new BadRequestException({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        errors,
    });
}

@Injectable()
export class LeadsService {
    private readonly logger = new Logger(LeadsService.name);

    constructor(
        private readonly leads: LeadRepository,
        private readonly sources: LeadSourceRepository,
        private readonly audit: AuditService,
    ) {}

    /**
     * The single-lead form. It applies the rules a CSV row gets: a new email adds a lead; an email that is
     * already a lead has its details updated, unless the lead is in a run that is still going.
     */
    async create(
        dto: CreateLeadInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<CreateLeadResult> {
        const source = await this.sources.findActiveById(dto.sourceId);
        if (!source) {
            throw validationFailed([
                { path: 'sourceId', message: 'Choose one of the lead sources' },
            ]);
        }

        const parsed = parseLeadInput(dto);
        if (!parsed.ok) {
            throw validationFailed(
                parsed.issues.map((issue) => ({
                    path: issue.field,
                    message: issue.message,
                })),
            );
        }
        const { lead: details, warnings } = parsed;

        let lead: LeadRecord | null = null;
        let outcome: LeadOutcome = 'NEW';
        let activeRun = false;

        let current = await this.leads.findByEmail(details.email);
        if (!current) {
            try {
                lead = await this.leads.create({
                    ...details,
                    sourceId: source.id,
                });
            } catch (error) {
                if (!(error instanceof LeadEmailTakenError)) throw error;
                // Someone added the same email a moment ago, so treat it as one that was there already.
                current = await this.leads.findByEmail(details.email);
            }
        }
        if (!lead) {
            if (!current)
                throw new Error('Lead vanished while it was being saved');
            activeRun = (await this.leads.withActiveRun([current.id])).has(
                current.id,
            );
            if (activeRun) {
                lead = current;
                outcome = 'IN_ACTIVE_RUN';
                warnings.push(
                    'This lead is in a run that is still going, so nothing was changed',
                );
            } else {
                const changes = leadChanges(current, details, {});
                lead = changes
                    ? await this.leads.update(current.id, changes)
                    : current;
                outcome = 'UPDATE';
                warnings.push(
                    'This email was already a lead; its details were updated',
                );
            }
        }

        const [blockedEmails, blockedPhones] = await Promise.all([
            this.leads.suppressed(Channel.EMAIL, [lead.email]),
            lead.phone
                ? this.leads.suppressed(Channel.WHATSAPP, [lead.phone])
                : Promise.resolve(new Set<string>()),
        ]);
        const doNotContact = {
            email: blockedEmails.has(lead.email),
            whatsapp: lead.phone !== null && blockedPhones.has(lead.phone),
        };
        if (doNotContact.email)
            warnings.push(
                'This email is on the do-not-contact list; no emails will be sent',
            );
        if (doNotContact.whatsapp)
            warnings.push(
                'This number is on the do-not-contact list; no WhatsApp messages will be sent',
            );

        await this.audit.record({
            userId: actor.id,
            action: outcome === 'NEW' ? 'lead.create' : 'lead.update',
            entity: 'lead',
            entityId: lead.id,
            detail: { outcome, sourceId: source.id },
            ip,
        });
        this.logger.log(`Lead ${lead.id} ${outcome} by user ${actor.id}`);
        return { outcome, lead, activeRun, warnings, doNotContact };
    }

    async list(
        query: ListLeadsQuery,
    ): Promise<Page<LeadRecord> & { activeRunIds: Set<number> }> {
        const { items, total } = await this.leads.findPage(
            { q: query.q, sourceId: query.sourceId },
            { skip: (query.page - 1) * query.pageSize, take: query.pageSize },
        );
        const activeRunIds = await this.leads.withActiveRun(
            items.map((lead) => lead.id),
        );
        return {
            items,
            total,
            page: query.page,
            pageSize: query.pageSize,
            activeRunIds,
        };
    }

    async get(id: number): Promise<{ lead: LeadRecord; activeRun: boolean }> {
        const lead = await this.leads.findById(id);
        if (!lead) throw new NotFoundException('Lead not found');
        const activeRun = (await this.leads.withActiveRun([id])).has(id);
        return { lead, activeRun };
    }
}
