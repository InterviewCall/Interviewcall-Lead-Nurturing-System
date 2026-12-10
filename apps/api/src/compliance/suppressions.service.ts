import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { normalizeEmail, normalizePhone } from '@app/common';
import { DatabaseService, suppressAddress } from '@app/database';
import { Channel, SuppressionReason } from '@app/prisma';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import { SuppressionRepository } from './suppression.repository.js';
import type {
    AddSuppressionInput,
    AddSuppressionResult,
    ListSuppressionsQuery,
    SuppressionView,
} from './types/compliance.types.js';

@Injectable()
export class SuppressionsService {
    constructor(
        private readonly db: DatabaseService,
        private readonly entries: SuppressionRepository,
        private readonly audit: AuditService,
    ) {}

    async list(query: ListSuppressionsQuery): Promise<Page<SuppressionView>> {
        const { items, total } = await this.entries.page(query);
        return { items, total, page: query.page, pageSize: query.pageSize };
    }

    /**
     * Adds someone to the do-not-contact list. "They asked us to stop" also stops every run they are in; a
     * manual entry only keeps the one channel from being used.
     */
    async add(
        input: AddSuppressionInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<AddSuppressionResult> {
        const address =
            input.channel === Channel.EMAIL
                ? normalizeEmail(input.address)
                : normalizePhone(input.address);
        if (!address)
            throw new BadRequestException({
                statusCode: 400,
                code: 'VALIDATION_FAILED',
                message: 'Validation failed',
                errors: [
                    {
                        path: 'address',
                        message:
                            input.channel === Channel.EMAIL
                                ? 'Not a valid email address'
                                : 'Not a valid phone number',
                    },
                ],
            });

        const outcome = await this.db.$transaction((tx) =>
            suppressAddress(tx, {
                channel: input.channel,
                address,
                reason: SuppressionReason[input.reason],
                note: input.note || null,
                createdById: actor.id,
                now: new Date(),
            }),
        );
        const entry = (await this.entries.findByAddress(
            input.channel,
            address,
        ))!;
        if (outcome.added || outcome.upgraded || outcome.stoppedEnrollments > 0)
            await this.audit.record({
                userId: actor.id,
                action: 'suppression.add',
                entity: 'suppression',
                entityId: entry.id,
                detail: {
                    channel: input.channel,
                    address,
                    reason: entry.reason,
                    stoppedEnrollments: outcome.stoppedEnrollments,
                    cancelledMessages: outcome.cancelledMessages,
                },
                ip,
            });
        return {
            entry,
            added: outcome.added,
            stoppedEnrollments: outcome.stoppedEnrollments,
            cancelledMessages: outcome.cancelledMessages,
        };
    }

    /**
     * Takes an address off the list, so it can be contacted again. A run that was stopped because of the
     * entry stays stopped: the person is added to a new run, on purpose.
     */
    async remove(id: number, actor: AuthUser, ip: string | null): Promise<void> {
        const entry = await this.entries.find(id);
        if (!entry || !(await this.entries.remove(id)))
            throw new NotFoundException('Entry not found');
        await this.audit.record({
            userId: actor.id,
            action: 'suppression.remove',
            entity: 'suppression',
            entityId: id,
            detail: {
                channel: entry.channel,
                address: entry.address,
                reason: entry.reason,
            },
            ip,
        });
    }
}
