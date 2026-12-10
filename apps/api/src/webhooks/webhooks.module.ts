import { Module } from '@nestjs/common';
import { AisensyWebhookController } from './aisensy/aisensy-webhook.controller.js';
import { ProviderEventQueue } from './provider-event.queue.js';
import { SesWebhookController } from './ses/ses-webhook.controller.js';
import { SesWebhookService } from './ses/ses-webhook.service.js';
import { fetchSnsText } from './ses/sns-fetch.js';
import { SNS_FETCH, SnsVerifier } from './ses/sns-verifier.js';

/** What SES and AiSensy tell us about the messages we sent. Public routes: each proves itself. */
@Module({
    controllers: [SesWebhookController, AisensyWebhookController],
    providers: [
        ProviderEventQueue,
        SesWebhookService,
        SnsVerifier,
        { provide: SNS_FETCH, useValue: fetchSnsText },
    ],
})
export class WebhooksModule {}
