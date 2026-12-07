import { neverConnected } from '../network-error.js';
import { SendError, type SendResult } from '../send-error.js';
import type { OutgoingWhatsApp, WhatsAppSender } from './whatsapp-sender.js';

const TIMEOUT_MS = 15_000;

export interface AiSensySettings {
    apiKey: string;
    apiUrl: string;
    source: string;
}

/**
 * Sends an approved template message through AiSensy's Campaign API.
 * https://aisensy.com/docs/api-docs/api-reference-docs/
 */
export class AiSensySender implements WhatsAppSender {
    constructor(
        private readonly settings: AiSensySettings,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async send(message: OutgoingWhatsApp): Promise<SendResult> {
        let response: Response;
        let body: string;
        try {
            response = await this.fetchImpl(this.settings.apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    apiKey: this.settings.apiKey,
                    campaignName: message.campaignName,
                    // AiSensy takes the number with its country code and without the "+".
                    destination: message.phone.replace(/\D/g, ''),
                    userName: message.userName,
                    source: this.settings.source,
                    templateParams: message.templateParams,
                }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            body = await response.text();
        } catch (error) {
            throw new SendError(
                `AiSensy request failed: ${error instanceof Error ? error.message : String(error)}`,
                neverConnected(error) ? 'temporary' : 'unknown',
                { cause: error },
            );
        }

        if (!response.ok) {
            // The body can say why ("campaign not live", "template params mismatch"). It never echoes our key.
            const temporary = response.status === 429 || response.status >= 500;
            throw new SendError(
                `AiSensy responded ${response.status}: ${body.slice(0, 300)}`,
                temporary ? 'temporary' : 'permanent',
            );
        }

        const id = submittedMessageId(body);
        if (!id)
            throw new SendError(
                `AiSensy answered without a message id: ${body.slice(0, 300)}`,
                'unknown',
            );
        return { providerMessageId: id };
    }
}

function submittedMessageId(body: string): string | undefined {
    try {
        const id = (JSON.parse(body) as { submitted_message_id?: unknown })
            .submitted_message_id;
        return typeof id === 'string' && id ? id : undefined;
    } catch {
        return undefined;
    }
}
