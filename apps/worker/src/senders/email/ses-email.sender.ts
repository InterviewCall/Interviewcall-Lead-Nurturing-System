import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { MESSAGE_REF_PATTERN, SES_MESSAGE_TAG } from '@app/contracts';
import { neverConnected } from '../network-error.js';
import {
    SendError,
    type SendErrorKind,
    type SendResult,
} from '../send-error.js';
import type { EmailSender, OutgoingEmail } from './email-sender.js';

// AWS reports some throttling as a plain 400, which would otherwise look permanent.
const THROTTLED = new Set([
    'Throttling',
    'ThrottlingException',
    'TooManyRequestsException',
    'RequestLimitExceeded',
]);

export function createSesClient(region: string): SESv2Client {
    // One attempt only: a silent retry inside the SDK could send the same email twice. The queue does the retrying.
    return new SESv2Client({
        region,
        maxAttempts: 1,
        requestHandler: { connectionTimeout: 5_000, socketTimeout: 20_000 },
    });
}

/** "Priya from InterviewCall <hello@example.com>", encoded when the name is not plain ASCII. */
export function formatAddress({
    name,
    email,
}: {
    name: string;
    email: string;
}): string {
    const clean = name.replace(/["\\\r\n<>]/g, '').trim();
    if (!clean) return email;
    return /^[\x20-\x7e]*$/.test(clean)
        ? `"${clean}" <${email}>`
        : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?= <${email}>`;
}

function classify(error: unknown): SendErrorKind {
    const name = error instanceof Error ? error.name : '';
    const status = (error as { $metadata?: { httpStatusCode?: number } } | null)
        ?.$metadata?.httpStatusCode;
    if (THROTTLED.has(name) || status === 429) return 'temporary';
    if (status !== undefined) {
        if (status >= 500) return 'temporary';
        if (status >= 400) return 'permanent';
        return 'unknown';
    }
    // No HTTP answer at all. Missing credentials stop the request before it is made.
    return name === 'CredentialsProviderError' || neverConnected(error)
        ? 'temporary'
        : 'unknown';
}

/** Sends through AWS SES v2. Credentials come from the standard AWS chain (env vars, profile, instance role). */
export class SesEmailSender implements EmailSender {
    constructor(private readonly client: Pick<SESv2Client, 'send'>) {}

    async send(email: OutgoingEmail): Promise<SendResult> {
        if (!MESSAGE_REF_PATTERN.test(email.messageRef)) {
            throw new SendError(
                `Not a usable message reference: ${email.messageRef}`,
                'permanent',
            );
        }
        const command = new SendEmailCommand({
            FromEmailAddress: formatAddress(email.from),
            Destination: { ToAddresses: [email.to] },
            ReplyToAddresses: email.replyTo ? [email.replyTo] : undefined,
            ConfigurationSetName: email.configurationSet,
            EmailTags: [{ Name: SES_MESSAGE_TAG, Value: email.messageRef }],
            Content: {
                Simple: {
                    Subject: { Data: email.subject, Charset: 'UTF-8' },
                    Body: {
                        Html: { Data: email.html, Charset: 'UTF-8' },
                        Text: { Data: email.text, Charset: 'UTF-8' },
                    },
                    // RFC 8058 one-click unsubscribe, which Gmail asks of bulk senders.
                    Headers: email.unsubscribeUrl
                        ? [
                              {
                                  Name: 'List-Unsubscribe',
                                  Value: `<${email.unsubscribeUrl}>`,
                              },
                              {
                                  Name: 'List-Unsubscribe-Post',
                                  Value: 'List-Unsubscribe=One-Click',
                              },
                          ]
                        : undefined,
                },
            },
        });

        let messageId: string | undefined;
        try {
            messageId = (await this.client.send(command)).MessageId;
        } catch (error) {
            const name = error instanceof Error ? error.name : 'Error';
            const message =
                error instanceof Error ? error.message : String(error);
            throw new SendError(`SES ${name}: ${message}`, classify(error), {
                cause: error,
            });
        }
        if (!messageId)
            throw new SendError(
                'SES accepted the request but returned no message id',
                'unknown',
            );
        return { providerMessageId: messageId };
    }
}
