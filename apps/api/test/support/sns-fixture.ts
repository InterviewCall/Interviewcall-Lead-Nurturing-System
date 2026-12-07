import { createSign, generateKeyPairSync } from 'node:crypto';
import { SES_MESSAGE_TAG } from '@app/contracts';

// A key pair made fresh for each test run, standing in for the one AWS signs SNS messages with,
// so no private key is ever kept in the repository. The verifier accepts a public key where AWS
// would publish a certificate.
const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

export const TEST_PUBLIC_KEY = publicKey;
export const CERT_URL =
    'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-test.pem';
export const TOPIC_ARN = 'arn:aws:sns:ap-south-1:123456789012:ses-events';

const NOTIFICATION_FIELDS = [
    'Message',
    'MessageId',
    'Subject',
    'Timestamp',
    'TopicArn',
    'Type',
] as const;
const CONFIRMATION_FIELDS = [
    'Message',
    'MessageId',
    'SubscribeURL',
    'Timestamp',
    'Token',
    'TopicArn',
    'Type',
] as const;

/** Builds an SNS message signed the way AWS signs them. */
export function signedSnsMessage(
    overrides: Record<string, string | undefined> = {},
    version: '1' | '2' = '2',
): Record<string, string> {
    const message: Record<string, string | undefined> = {
        Type: 'Notification',
        MessageId: '22b80b92-fdea-4c2c-8f9d-bdfb0c7bf324',
        TopicArn: TOPIC_ARN,
        Message: '{}',
        Timestamp: '2026-12-05T08:00:00.000Z',
        SignatureVersion: version,
        SigningCertURL: CERT_URL,
        ...overrides,
    };
    const fields =
        message.Type === 'Notification'
            ? NOTIFICATION_FIELDS
            : CONFIRMATION_FIELDS;
    const text = fields
        .filter((field) => message[field] !== undefined)
        .map((field) => `${field}\n${message[field]}\n`)
        .join('');
    const signature = createSign(version === '1' ? 'RSA-SHA1' : 'RSA-SHA256')
        .update(text, 'utf8')
        .sign(privateKey, 'base64');
    return Object.fromEntries(
        Object.entries({ ...message, Signature: signature }).filter(
            ([, v]) => v !== undefined,
        ),
    ) as Record<string, string>;
}

/** The JSON SES puts inside a notification for the given kind of event. */
export function sesEvent(
    kind: string,
    ref: string,
    extra: Record<string, unknown> = {},
): string {
    return JSON.stringify({
        eventType: kind,
        mail: {
            timestamp: '2026-12-05T08:00:00.000Z',
            messageId: '0100019abc-test',
            tags: {
                [SES_MESSAGE_TAG]: [ref],
                'ses:source-ip': ['203.0.113.7'],
            },
        },
        ...extra,
    });
}
