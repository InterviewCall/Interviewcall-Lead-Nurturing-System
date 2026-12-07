import { Logger } from '@nestjs/common';
import type { SendResult } from '../send-error.js';
import type { OutgoingWhatsApp, WhatsAppSender } from './whatsapp-sender.js';

/** Development only: prints the message instead of sending it. The config refuses this driver in production. */
export class ConsoleWhatsAppSender implements WhatsAppSender {
    private readonly logger = new Logger('ConsoleWhatsApp');

    send(message: OutgoingWhatsApp): Promise<SendResult> {
        this.logger.log(
            `WhatsApp (not sent): campaign ${message.campaignName} to ${message.phone} ` +
                `with ${JSON.stringify(message.templateParams)}`,
        );
        return Promise.resolve({
            providerMessageId: `console-${message.messageRef}`,
        });
    }
}
