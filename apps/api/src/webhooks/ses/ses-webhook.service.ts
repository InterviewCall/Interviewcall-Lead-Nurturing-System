import {
    BadRequestException,
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
    ServiceUnavailableException,
} from '@nestjs/common';
import type { ProviderEventJob } from '@app/contracts';
import { APP_CONFIG } from '../../config/app.config.js';
import type { AppConfig } from '../../config/types/app-config.types.js';
import { ProviderEventQueue } from '../provider-event.queue.js';
import { interpretSesEvent } from './ses-event.js';
import {
    InvalidSnsMessageError,
    isSnsUrl,
    SNS_FETCH,
    snsMessageSchema,
    SnsVerifier,
    type SnsFetch,
    type SnsMessage,
} from './sns-verifier.js';

export type SesWebhookResult =
    | 'queued'
    | 'ignored'
    | 'subscribed'
    | 'unsubscribed';

/** What Amazon SNS posts when SES reports on an email: only after it proves who it is and which topic it is for. */
@Injectable()
export class SesWebhookService {
    private readonly logger = new Logger(SesWebhookService.name);

    constructor(
        @Inject(APP_CONFIG) private readonly config: AppConfig,
        private readonly verifier: SnsVerifier,
        private readonly queue: ProviderEventQueue,
        @Inject(SNS_FETCH) private readonly fetchText: SnsFetch,
    ) {}

    async handle(body: unknown): Promise<SesWebhookResult> {
        const topic = this.config.webhooks.sesTopicArn;
        if (!topic)
            throw new ServiceUnavailableException(
                'The SES webhook is not set up: MAIL_EVENTS_TOPIC_ARN is empty',
            );

        const message = this.parse(body);
        // Cheap checks first. A message for another topic is refused before any certificate is fetched.
        if (message.TopicArn !== topic)
            throw new ForbiddenException('Not the topic this API listens to');
        try {
            await this.verifier.verify(message);
        } catch (error) {
            if (error instanceof InvalidSnsMessageError)
                throw new ForbiddenException(error.message);
            throw error;
        }

        switch (message.Type) {
            case 'SubscriptionConfirmation':
                return this.confirmSubscription(message);
            case 'UnsubscribeConfirmation':
                // AWS removed our subscription (someone deleted it, or the endpoint failed for too long).
                this.logger.warn(
                    `SNS says the subscription to ${message.TopicArn} was removed. No more delivery reports will arrive until it is subscribed again.`,
                );
                return 'unsubscribed';
            case 'Notification':
                return this.queueReport(message);
        }
    }

    /** SNS sends JSON as text/plain, so the body is usually a string. */
    private parse(body: unknown): SnsMessage {
        let json: unknown = body;
        if (typeof body === 'string') {
            try {
                json = JSON.parse(body);
            } catch {
                throw new BadRequestException('The body is not JSON');
            }
        }
        const parsed = snsMessageSchema.safeParse(json);
        if (!parsed.success)
            throw new BadRequestException('Not an SNS message');
        return parsed.data;
    }

    private async confirmSubscription(
        message: SnsMessage,
    ): Promise<SesWebhookResult> {
        if (!message.SubscribeURL || !isSnsUrl(message.SubscribeURL))
            throw new BadRequestException('The confirmation address is not SNS');
        try {
            await this.fetchText(message.SubscribeURL);
        } catch (error) {
            // A 5xx makes SNS try again later, which is what we want.
            this.logger.error(
                `Could not confirm the SNS subscription: ${(error as Error).message}`,
            );
            throw new ServiceUnavailableException(
                'Could not confirm the subscription',
            );
        }
        this.logger.log(`Subscribed to ${message.TopicArn}`);
        return 'subscribed';
    }

    private async queueReport(message: SnsMessage): Promise<SesWebhookResult> {
        const update = interpretSesEvent(message.Message);
        // Not about an email of ours (a test email, another application sharing the topic), or a kind we don't track.
        if (!update) return 'ignored';

        let payload: unknown;
        try {
            payload = JSON.parse(message.Message);
        } catch {
            payload = undefined;
        }
        const job: ProviderEventJob = {
            provider: 'ses',
            // SNS gives each notification its own id and repeats it when it sends the same one again.
            eventId: `ses-${message.MessageId.replace(/[^A-Za-z0-9-]/g, '')}`,
            messageRef: update.ref,
            type: update.type,
            detail: update.detail,
            at: update.at.toISOString(),
            permanent: update.permanent,
            payload,
        };
        await this.queue.enqueue(job);
        return 'queued';
    }
}
