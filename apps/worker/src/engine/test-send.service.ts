import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Channel } from '@app/prisma';
import type { TestSendJob, TestSendResult } from '@app/contracts';
import { WORKER_CONFIG, type WorkerConfig } from '../config/worker.config.js';
import {
    EMAIL_SENDER,
    type EmailSender,
} from '../senders/email/email-sender.js';
import { SendError } from '../senders/send-error.js';
import {
    WHATSAPP_SENDER,
    type WhatsAppSender,
} from '../senders/whatsapp/whatsapp-sender.js';
import { composeEmail, composeWhatsApp, unsubscribeUrl } from './compose.js';

const TEST_FOOTER = 'This is a test message. You are not on a nurture list.';

/**
 * Sends one template to one address, so a person can see it as a lead would. It reaches the real provider,
 * whatever any run's dry-run setting says, and is not recorded as a message.
 * It reports a failure by throwing, which the API that is waiting for the job turns into an answer.
 */
@Injectable()
export class TestSendService {
    constructor(
        private readonly db: DatabaseService,
        @Inject(EMAIL_SENDER) private readonly email: EmailSender,
        @Inject(WHATSAPP_SENDER) private readonly whatsapp: WhatsAppSender,
        @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    ) {}

    async send(job: TestSendJob): Promise<TestSendResult> {
        const template = await this.db.template.findUnique({
            where: { id: job.templateId },
        });
        if (!template)
            throw new SendError('That template does not exist', 'permanent');

        // The page a link would open, and the utm_content a real message of this template would carry.
        const step = await this.db.sequenceStep.findFirst({
            where: { templateId: template.id },
            orderBy: [{ sequenceId: 'desc' }, { day: 'asc' }],
            select: {
                utmContent: true,
                sequence: { select: { linkUrl: true } },
            },
        });
        const sequence =
            step?.sequence ??
            (await this.db.sequence.findFirst({
                where: { active: true },
                orderBy: { id: 'desc' },
                select: { linkUrl: true },
            }));
        if (!sequence)
            throw new SendError(
                'There is no sequence to take the link from',
                'permanent',
            );
        const link = {
            url: sequence.linkUrl,
            utmContent: step?.utmContent ?? 'test',
        };
        const messageRef = `test-${Date.now().toString(36)}`;

        try {
            if (template.channel === Channel.EMAIL) {
                const profile = job.senderProfileId
                    ? await this.db.senderProfile.findUnique({
                          where: { id: job.senderProfileId },
                      })
                    : await this.db.senderProfile.findFirst({
                          where: { active: true },
                          orderBy: { id: 'asc' },
                      });
                if (!profile)
                    throw new SendError(
                        'There is no sender profile to send from',
                        'permanent',
                    );
                const source = job.leadSourceId
                    ? await this.db.leadSource.findUnique({
                          where: { id: job.leadSourceId },
                          select: { footerText: true },
                      })
                    : null;
                const result = await this.email.send(
                    composeEmail({
                        messageRef,
                        template,
                        lead: { fullName: job.firstName, email: job.to },
                        profile,
                        link,
                        footerText: source?.footerText ?? TEST_FOOTER,
                        // Message 0 belongs to no one, so a click on it changes nothing.
                        unsubscribeUrl: unsubscribeUrl(
                            this.config.unsubscribe,
                            0,
                        ),
                        subjectPrefix: '[Test] ',
                    }),
                );
                return { providerMessageId: result.providerMessageId };
            }

            const result = await this.whatsapp.send(
                composeWhatsApp({
                    messageRef,
                    template,
                    lead: {
                        fullName: job.firstName,
                        email: '',
                        phone: job.to,
                        company: null,
                    },
                    phone: job.to,
                    link,
                }),
            );
            return { providerMessageId: result.providerMessageId };
        } catch (error) {
            if (error instanceof SendError) throw error;
            // A template that cannot be filled in is a problem with the template, and the person should be told so.
            throw new SendError(
                error instanceof Error ? error.message : String(error),
                'permanent',
                { cause: error },
            );
        }
    }
}
