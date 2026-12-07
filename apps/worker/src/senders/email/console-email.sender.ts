import { Logger } from '@nestjs/common';
import type { SendResult } from '../send-error.js';
import type { EmailSender, OutgoingEmail } from './email-sender.js';

/** Development only: prints the email instead of sending it. The config refuses this driver in production. */
export class ConsoleEmailSender implements EmailSender {
    private readonly logger = new Logger('ConsoleEmail');

    send(email: OutgoingEmail): Promise<SendResult> {
        this.logger.log(
            `\n--- email (not sent) ---\nFrom: ${email.from.name} <${email.from.email}>\nTo: ${email.to}\n` +
                `Subject: ${email.subject}\n\n${email.text}\n------------------------`,
        );
        return Promise.resolve({
            providerMessageId: `console-${email.messageRef}`,
        });
    }
}
