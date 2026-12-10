import { Inject, Injectable, Logger } from '@nestjs/common';
import { blockedChannels } from '@app/common';
import { earliestNextSend } from '@app/scheduling';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    RunStatus,
} from '@app/prisma';
import { WORKER_CONFIG, type WorkerConfig } from '../config/worker.config.js';
import {
    EMAIL_SENDER,
    type EmailSender,
    type OutgoingEmail,
} from '../senders/email/email-sender.js';
import { SendError } from '../senders/send-error.js';
import {
    WHATSAPP_SENDER,
    type OutgoingWhatsApp,
    type WhatsAppSender,
} from '../senders/whatsapp/whatsapp-sender.js';
import {
    composeEmail,
    composeWhatsApp,
    TemplateProblem,
    unsubscribeUrl,
} from './compose.js';
import { EngineRepository, type MessageToSend } from './engine.repository.js';

/** What happened to the message, for the logs and the tests. */
export type SendOutcome =
    | 'sent'
    | 'dry-run'
    | 'ignored'
    | 'cancelled'
    | 'released'
    | 'failed'
    | 'unknown'
    | 'retry';

type Prepared =
    | { channel: 'EMAIL'; email: OutgoingEmail }
    | { channel: 'WHATSAPP'; whatsapp: OutgoingWhatsApp };

const errorText = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

/**
 * Sends one message. The dispatcher already decided it is due; this is the last look before it leaves, and
 * what is true by then wins: a run paused, a lead stopped or an address blocked in the meantime all stop it.
 */
@Injectable()
export class SendService {
    private readonly logger = new Logger(SendService.name);

    constructor(
        private readonly repo: EngineRepository,
        @Inject(EMAIL_SENDER) private readonly email: EmailSender,
        @Inject(WHATSAPP_SENDER) private readonly whatsapp: WhatsAppSender,
        @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    ) {}

    /**
     * `lastAttempt` is whether BullMQ will not try this job again: a failure that could be tried again is
     * then final.
     * Throws only for a failure worth another attempt, so BullMQ retries it with its backoff.
     */
    async send(
        messageId: number,
        lastAttempt: boolean,
        now: Date = new Date(),
    ): Promise<SendOutcome> {
        const message = await this.repo.messageToSend(messageId);
        if (!message) {
            this.logger.warn(`Message ${messageId} does not exist`);
            return 'ignored';
        }

        // A job that comes back for a message already being sent means the worker died mid-send. It may have
        // gone out, so it is never sent again.
        if (message.status === MessageStatus.SENDING) {
            await this.repo.settle(
                messageId,
                [MessageStatus.SENDING],
                'UNKNOWN',
                'The worker stopped while sending, so it may or may not have gone out',
            );
            this.logger.warn(`Message ${messageId} was left mid-send: UNKNOWN`);
            return 'unknown';
        }
        if (message.status !== MessageStatus.QUEUED) return 'ignored';

        const before = await this.lastLook(message);
        if (before) return before;

        // Looked up before the message is marked, so a database hiccup here leaves it QUEUED for the retry.
        const utmContent = await this.repo.utmContent(
            message.run.sequenceId,
            message.day,
            message.channel,
        );

        if (!(await this.repo.markSending(messageId))) return 'ignored';

        let prepared: Prepared;
        try {
            prepared = this.prepare(message, utmContent);
        } catch (error) {
            // Nothing was sent, and sending again will not build it any better.
            const reason = errorText(error);
            await this.repo.settle(
                messageId,
                [MessageStatus.SENDING],
                'FAILED',
                reason,
            );
            this.logger.warn(`Message ${messageId} cannot be built: ${reason}`);
            return 'failed';
        }

        let providerMessageId: string;
        try {
            providerMessageId = await this.transmit(message, prepared, now);
        } catch (error) {
            return this.failed(message, error, lastAttempt);
        }

        const recorded = await this.repo.markSent(
            messageId,
            providerMessageId,
            now,
        );
        if (!recorded)
            this.logger.error(
                `Message ${messageId} went out as ${providerMessageId} but was no longer SENDING`,
            );
        await this.repo.postponeNextDay(
            message.enrollmentId,
            message.day,
            earliestNextSend(now, message.run.dayMinutes),
        );
        return message.run.dryRun ? 'dry-run' : 'sent';
    }

    /** Pause, stop and do-not-contact, checked again just before the send. Null means it may go. */
    private async lastLook(
        message: MessageToSend,
    ): Promise<SendOutcome | null> {
        const { run, enrollment } = message;
        if (
            run.status === RunStatus.CANCELLED ||
            enrollment.status !== EnrollmentStatus.ACTIVE
        ) {
            await this.stop(message.id, 'Stopped before it was sent');
            return 'cancelled';
        }
        if (run.status === RunStatus.PAUSED) {
            await this.repo.release(message.id);
            return 'released';
        }

        const { lead } = enrollment;
        const blocked = blockedChannels(
            await this.repo.suppressionsFor(lead.email, lead.phone),
        );
        if (blocked[message.channel]) {
            await this.stop(message.id, 'On the do-not-contact list');
            return 'cancelled';
        }
        if (message.channel === Channel.WHATSAPP && !lead.phone) {
            await this.stop(message.id, 'The lead has no phone number');
            return 'cancelled';
        }
        return null;
    }

    private async stop(id: number, why: string): Promise<void> {
        await this.repo.settle(id, [MessageStatus.QUEUED], 'CANCELLED', why);
    }

    /** Builds what will be sent. Throws if the template or the lead's details cannot make a message. */
    private prepare(
        message: MessageToSend,
        utmContent: string | null,
    ): Prepared {
        const { run, enrollment, template } = message;
        const { lead } = enrollment;
        if (!utmContent)
            throw new TemplateProblem(
                `The sequence has no step for day ${message.day} on ${message.channel}`,
            );
        const link = { url: run.sequence.linkUrl, utmContent };
        const messageRef = String(message.id);

        if (message.channel === Channel.EMAIL) {
            return {
                channel: 'EMAIL',
                email: composeEmail({
                    messageRef,
                    template,
                    lead,
                    profile: run.senderProfile,
                    link,
                    footerText: lead.source.footerText,
                    unsubscribeUrl: unsubscribeUrl(
                        this.config.unsubscribe,
                        message.id,
                    ),
                }),
            };
        }
        return {
            channel: 'WHATSAPP',
            whatsapp: composeWhatsApp({
                messageRef,
                template,
                lead,
                phone: lead.phone!,
                link,
            }),
        };
    }

    /** Hands the message to the provider, or, on a dry run, only records it. Returns the provider's id. */
    private async transmit(
        message: MessageToSend,
        prepared: Prepared,
        now: Date,
    ): Promise<string> {
        if (message.run.dryRun) {
            if (prepared.channel === 'EMAIL') {
                const { email } = prepared;
                await this.repo.recordDryRun(
                    message.id,
                    `Would send "${email.subject}" to ${email.to}`,
                    {
                        channel: 'EMAIL',
                        from: `${email.from.name} <${email.from.email}>`,
                        to: email.to,
                        subject: email.subject,
                        text: email.text.slice(0, 4000),
                    },
                    now,
                );
            } else {
                const { whatsapp } = prepared;
                await this.repo.recordDryRun(
                    message.id,
                    `Would send campaign ${whatsapp.campaignName} to ${whatsapp.phone}`,
                    {
                        channel: 'WHATSAPP',
                        campaign: whatsapp.campaignName,
                        to: whatsapp.phone,
                        userName: whatsapp.userName,
                        params: whatsapp.templateParams,
                    },
                    now,
                );
            }
            return `dry-run-${message.id}`;
        }
        const result =
            prepared.channel === 'EMAIL'
                ? await this.email.send(prepared.email)
                : await this.whatsapp.send(prepared.whatsapp);
        return result.providerMessageId;
    }

    /** What a failed send becomes, by what the failure says about whether the message went out. */
    private async failed(
        message: MessageToSend,
        error: unknown,
        lastAttempt: boolean,
    ): Promise<SendOutcome> {
        const reason = errorText(error);
        const sending = [MessageStatus.SENDING];

        const kind = error instanceof SendError ? error.kind : 'unknown';
        if (kind === 'permanent') {
            await this.repo.settle(message.id, sending, 'FAILED', reason);
            this.logger.warn(`Message ${message.id} was refused: ${reason}`);
            return 'failed';
        }
        if (kind === 'temporary') {
            if (lastAttempt) {
                await this.repo.settle(
                    message.id,
                    sending,
                    'FAILED',
                    `Gave up after repeated tries: ${reason}`,
                );
                this.logger.warn(`Message ${message.id} gave up: ${reason}`);
                return 'failed';
            }
            await this.repo.backToQueue(message.id, reason);
            this.logger.warn(
                `Message ${message.id} will be tried again: ${reason}`,
            );
            throw error;
        }

        // It may have been sent. Sending it again could mean two emails, so a person looks at it instead.
        await this.repo.settle(message.id, sending, 'UNKNOWN', reason);
        this.logger.error(
            `Message ${message.id} may or may not have gone out: ${reason}`,
        );
        return 'unknown';
    }
}
