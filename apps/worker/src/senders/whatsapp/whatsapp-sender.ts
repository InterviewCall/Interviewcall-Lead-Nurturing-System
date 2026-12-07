import type { SendResult } from '../send-error.js';

export const WHATSAPP_SENDER = Symbol('WHATSAPP_SENDER');

export interface OutgoingWhatsApp {
    /** Our message id, for logs. AiSensy does not echo it back. */
    messageRef: string;
    campaignName: string;
    /** E.164. */
    phone: string;
    userName: string;
    templateParams: string[];
}

export interface WhatsAppSender {
    /** Resolves once the provider has accepted the message. Throws SendError otherwise. */
    send(message: OutgoingWhatsApp): Promise<SendResult>;
}
