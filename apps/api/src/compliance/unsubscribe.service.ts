import { Inject, Injectable } from '@nestjs/common';
import { maskEmail, verifyUnsubscribeToken } from '@app/common';
import { DatabaseService, suppressAddress } from '@app/database';
import { Channel, SuppressionReason } from '@app/prisma';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG } from '../config/app.config.js';
import type { AppConfig } from '../config/types/app-config.types.js';

export type UnsubscribeView =
    | { kind: 'invalid' }
    /** A test email from the dashboard: nothing to unsubscribe. */
    | { kind: 'test' }
    | { kind: 'ready'; maskedEmail: string; alreadyDone: boolean }
    | { kind: 'done'; maskedEmail: string };

/** The unsubscribe link in every email: a person's own request, which no one at the company has to act on. */
@Injectable()
export class UnsubscribeService {
    constructor(
        @Inject(APP_CONFIG) private readonly config: AppConfig,
        private readonly db: DatabaseService,
        private readonly audit: AuditService,
    ) {}

    /** What the link is for, without changing anything. */
    async look(token: string): Promise<UnsubscribeView> {
        const target = await this.resolve(token);
        if (target === 'test') return { kind: 'test' };
        if (!target) return { kind: 'invalid' };
        const listed = await this.db.suppression.findFirst({
            where: {
                channel: Channel.EMAIL,
                address: target.email,
                reason: {
                    in: [
                        SuppressionReason.UNSUBSCRIBED,
                        SuppressionReason.COMPLAINED,
                    ],
                },
            },
            select: { id: true },
        });
        return {
            kind: 'ready',
            maskedEmail: maskEmail(target.email),
            alreadyDone: listed !== null,
        };
    }

    /**
     * Unsubscribes the person the link was made for: the address goes on the do-not-contact list, and every run
     * they are in stops. Safe to do again.
     */
    async unsubscribe(
        token: string,
        ip: string | null,
    ): Promise<UnsubscribeView> {
        const target = await this.resolve(token);
        if (target === 'test') return { kind: 'test' };
        if (!target) return { kind: 'invalid' };

        const outcome = await this.db.$transaction((tx) =>
            suppressAddress(tx, {
                channel: Channel.EMAIL,
                address: target.email,
                reason: SuppressionReason.UNSUBSCRIBED,
                note: 'Used the unsubscribe link in an email',
                now: new Date(),
            }),
        );
        if (outcome.added || outcome.upgraded || outcome.stoppedEnrollments > 0)
            await this.audit.record({
                userId: null,
                action: 'lead.unsubscribe',
                entity: 'lead',
                entityId: target.leadId,
                detail: {
                    messageId: target.messageId,
                    stoppedEnrollments: outcome.stoppedEnrollments,
                    cancelledMessages: outcome.cancelledMessages,
                },
                ip,
            });
        return { kind: 'done', maskedEmail: maskEmail(target.email) };
    }

    private async resolve(
        token: string,
    ): Promise<
        'test' | { messageId: number; leadId: number; email: string } | null
    > {
        const messageId = verifyUnsubscribeToken(
            this.config.unsubscribe.secret,
            token,
        );
        if (messageId === null) return null;
        // Test emails are made with message 0. They belong to no one.
        if (messageId === 0) return 'test';
        const message = await this.db.message.findUnique({
            where: { id: messageId },
            select: {
                enrollment: {
                    select: { lead: { select: { id: true, email: true } } },
                },
            },
        });
        const lead = message?.enrollment.lead;
        return lead ? { messageId, leadId: lead.id, email: lead.email } : null;
    }
}
