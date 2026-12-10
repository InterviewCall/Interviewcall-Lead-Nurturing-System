import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * What the secret is outside production, so a fresh clone sends and unsubscribes without setup. It signs
 * nothing that matters there. The API and the worker must agree, so it lives here.
 */
export const DEV_UNSUBSCRIBE_SECRET =
    'development-only-unsubscribe-secret-0123456789';

const signature = (secret: string, messageId: number): string =>
    createHmac('sha256', secret)
        .update(`unsubscribe:${messageId}`)
        .digest('base64url')
        .slice(0, 27);

/**
 * The token in an unsubscribe link: the message it came from and a signature only we can make, so a link
 * cannot be forged or guessed for someone else's message. Message 0 is used by test emails.
 */
export function signUnsubscribeToken(
    secret: string,
    messageId: number,
): string {
    if (!Number.isInteger(messageId) || messageId < 0)
        throw new Error(`Invalid message id: ${messageId}`);
    return `${messageId}.${signature(secret, messageId)}`;
}

/** The message id inside a genuine token, or null for anything else. */
export function verifyUnsubscribeToken(
    secret: string,
    token: string,
): number | null {
    const match = /^(\d{1,12})\.([A-Za-z0-9_-]{27})$/.exec(token);
    if (!match) return null;
    const messageId = Number(match[1]);
    const expected = Buffer.from(signature(secret, messageId));
    const given = Buffer.from(match[2]!);
    return given.length === expected.length && timingSafeEqual(given, expected)
        ? messageId
        : null;
}
