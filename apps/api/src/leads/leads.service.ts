import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import {
    blockedChannels,
    LEAD_LIMITS,
    leadChanges,
    parseLeadInput,
    type LeadDetails,
} from '@app/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import { LeadSourceRepository } from '../lead-sources/lead-source.repository.js';
import {
    LeadEmailTakenError,
    LeadInRunError,
    LeadRepository,
} from './lead.repository.js';
import type {
    CreateLeadInput,
    ListLeadsQuery,
    UpdateLeadInput,
} from './types/lead-input.types.js';
import type {
    CreateLeadResult,
    DoNotContact,
    LeadEdit,
    LeadOutcome,
    LeadRecord,
    UpdateLeadResult,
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

        const doNotContact = await this.doNotContactFor(lead, warnings);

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

    /**
     * The rule the sender uses: someone who unsubscribed or complained on one channel is blocked on both. Adds what
     * a person should know about it to `warnings`.
     */
    private async doNotContactFor(
        lead: LeadRecord,
        warnings: string[],
    ): Promise<DoNotContact> {
        const blocked = blockedChannels(
            await this.leads.suppressionsFor(lead.email, lead.phone),
        );
        const doNotContact = {
            email: blocked.EMAIL,
            whatsapp: lead.phone !== null && blocked.WHATSAPP,
        };
        if (doNotContact.email)
            warnings.push(
                'This email is on the do-not-contact list; no emails will be sent',
            );
        if (doNotContact.whatsapp)
            warnings.push(
                'This number is on the do-not-contact list; no WhatsApp messages will be sent',
            );
        return doNotContact;
    }

    /**
     * Edits one lead. Only the fields sent change, and every value goes through the rules a new lead gets, with
     * one difference: a value that cannot be used is refused, never dropped, so a typo cannot erase what was there.
     * The phone number can be changed but not removed.
     * A lead in a run that is still going can be edited; their messages not yet sent use the new details.
     */
    async update(
        id: number,
        dto: UpdateLeadInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<UpdateLeadResult> {
        const current = await this.leads.findById(id);
        if (!current) throw new NotFoundException('Lead not found');

        const parsed = parseLeadInput(
            {
                fullName: dto.fullName ?? current.fullName,
                email: dto.email ?? current.email,
                phone: dto.phone !== undefined ? dto.phone : current.phone,
                company:
                    dto.company !== undefined ? dto.company : current.company,
                ctc: dto.ctc !== undefined ? dto.ctc : current.ctc,
                graduationYear:
                    dto.graduationYear !== undefined
                        ? dto.graduationYear
                        : current.graduationYear,
                domain: dto.domain !== undefined ? dto.domain : current.domain,
            },
            {
                // A lead saved before a phone was required can still have its other details edited.
                requirePhone: false,
            },
        );
        const issues = parsed.ok
            ? this.unusableValues(dto, parsed.lead)
            : parsed.issues.map((issue) => ({
                  path: issue.field,
                  message: issue.message,
              }));

        if (
            dto.phone !== undefined &&
            (dto.phone === null || dto.phone.trim() === '')
        ) {
            issues.push({
                path: 'phone',
                message: 'A phone number is required, so it cannot be removed',
            });
        }

        if (dto.sourceId !== undefined && dto.sourceId !== current.sourceId) {
            const source = await this.sources.findActiveById(dto.sourceId);
            if (!source)
                issues.push({
                    path: 'sourceId',
                    message: 'Choose one of the lead sources',
                });
        }
        if (!parsed.ok || issues.length > 0) throw validationFailed(issues);

        const details = parsed.lead;
        const edit: LeadEdit = {};
        for (const field of [
            'fullName',
            'email',
            'phone',
            'company',
            'ctc',
            'graduationYear',
            'domain',
        ] as const) {
            // A field that was not sent is never touched, even if the rules would clean it differently today.
            if (dto[field] === undefined) continue;
            if (details[field] !== current[field])
                Object.assign(edit, { [field]: details[field] });
        }
        if (dto.sourceId !== undefined && dto.sourceId !== current.sourceId)
            edit.sourceId = dto.sourceId;

        const changed = Object.keys(edit);
        const warnings = [...(parsed.ok ? parsed.warnings : [])];
        const activeRun = (await this.leads.withActiveRun([id])).has(id);
        let lead = current;

        if (changed.length > 0) {
            if (edit.email) {
                const holder = await this.leads.findByEmail(edit.email);
                if (holder && holder.id !== id)
                    throw new ConflictException(
                        'Another lead already has this email',
                    );
            }
            try {
                lead = await this.leads.update(id, edit);
            } catch (error) {
                if (error instanceof LeadEmailTakenError)
                    throw new ConflictException(
                        'Another lead already has this email',
                    );
                throw error;
            }
            if (activeRun) {
                if (edit.email)
                    warnings.push(
                        'This lead is in a run that is still going: emails not yet sent will go to the new address',
                    );
                if (edit.phone && current.phone === null)
                    warnings.push(
                        'WhatsApp messages are planned when a run starts, so this number does not add them to the run this lead is already in',
                    );
            }
            await this.audit.record({
                userId: actor.id,
                action: 'lead.edit',
                entity: 'lead',
                entityId: id,
                // The names of the fields only: the values are the lead's own details.
                detail: { fields: changed },
                ip,
            });
            this.logger.log(`Lead ${id} edited by user ${actor.id}`);
        }

        const doNotContact = await this.doNotContactFor(lead, warnings);
        return { lead, activeRun, changed, warnings, doNotContact };
    }

    /** A value the person typed that the lead rules could not keep, which an edit must not turn into a blank. */
    private unusableValues(
        dto: UpdateLeadInput,
        details: LeadDetails,
    ): { path: string; message: string }[] {
        const typed = (value: unknown) =>
            typeof value === 'number' ||
            (typeof value === 'string' && value.trim() !== '');
        const checks = [
            ['phone', 'Not a usable mobile number'],
            ['company', `Longer than ${LEAD_LIMITS.company} characters`],
            ['ctc', `Longer than ${LEAD_LIMITS.ctc} characters`],
            ['domain', `Longer than ${LEAD_LIMITS.domain} characters`],
            ['graduationYear', 'Use a year from 1900 to 2099'],
        ] as const;
        return checks
            .filter(([field]) => typed(dto[field]) && details[field] === null)
            .map(([field, message]) => ({ path: field, message }));
    }

    /** Removes a lead and all that was theirs. Refused while they are in a run that is still going. */
    async remove(
        id: number,
        actor: AuthUser,
        ip: string | null,
    ): Promise<void> {
        const lead = await this.leads.findById(id);
        if (!lead) throw new NotFoundException('Lead not found');
        let enrollments: number;
        try {
            ({ enrollments } = await this.leads.remove(id));
        } catch (error) {
            if (error instanceof LeadInRunError)
                throw new ConflictException(
                    'This lead is in a run that is still going. Stop them first, then remove them.',
                );
            throw error;
        }
        await this.audit.record({
            userId: actor.id,
            action: 'lead.delete',
            entity: 'lead',
            entityId: id,
            // No name or address: the point of removing a lead is that they are gone.
            detail: { sourceId: lead.sourceId, runs: enrollments },
            ip,
        });
        this.logger.log(`Lead ${id} removed by user ${actor.id}`);
    }

    async list(
        query: ListLeadsQuery,
    ): Promise<Page<LeadRecord> & { activeRunIds: Set<number> }> {
        const { items, total } = await this.leads.findPage(
            {
                q: query.q,
                sourceId: query.sourceId,
                runStatus: query.runStatus,
            },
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
