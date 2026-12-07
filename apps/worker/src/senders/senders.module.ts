import { Logger, Module } from '@nestjs/common';
import { WORKER_CONFIG, type WorkerConfig } from '../config/worker.config.js';
import { ConsoleEmailSender } from './email/console-email.sender.js';
import { EMAIL_SENDER, type EmailSender } from './email/email-sender.js';
import { createSesClient, SesEmailSender } from './email/ses-email.sender.js';
import { AiSensySender } from './whatsapp/aisensy.sender.js';
import { ConsoleWhatsAppSender } from './whatsapp/console-whatsapp.sender.js';
import {
    WHATSAPP_SENDER,
    type WhatsAppSender,
} from './whatsapp/whatsapp-sender.js';

/** The providers behind each channel, chosen by configuration. */
@Module({
    providers: [
        {
            provide: EMAIL_SENDER,
            inject: [WORKER_CONFIG],
            useFactory: ({ mail }: WorkerConfig): EmailSender => {
                new Logger('Senders').log(`Email driver: ${mail.driver}`);
                return mail.driver === 'ses'
                    ? new SesEmailSender(createSesClient(mail.region!))
                    : new ConsoleEmailSender();
            },
        },
        {
            provide: WHATSAPP_SENDER,
            inject: [WORKER_CONFIG],
            useFactory: ({ whatsapp }: WorkerConfig): WhatsAppSender => {
                new Logger('Senders').log(
                    `WhatsApp driver: ${whatsapp.driver}`,
                );
                return whatsapp.driver === 'aisensy'
                    ? new AiSensySender({
                          ...whatsapp,
                          apiKey: whatsapp.apiKey!,
                      })
                    : new ConsoleWhatsAppSender();
            },
        },
    ],
    exports: [EMAIL_SENDER, WHATSAPP_SENDER],
})
export class SendersModule {}
