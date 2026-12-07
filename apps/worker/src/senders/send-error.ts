/**
 * What a failed send means for the message:
 *  - temporary: it certainly did not go out, so trying again is safe and may work.
 *  - permanent: trying again won't change the answer.
 *  - unknown: it may have gone out. Never resend automatically.
 */
export type SendErrorKind = 'temporary' | 'permanent' | 'unknown';

export class SendError extends Error {
    constructor(
        message: string,
        readonly kind: SendErrorKind,
        options?: { cause?: unknown },
    ) {
        super(message, options);
        this.name = 'SendError';
    }
}

export interface SendResult {
    /** The provider's id for the accepted message; delivery reports are matched on it. */
    providerMessageId: string;
}
