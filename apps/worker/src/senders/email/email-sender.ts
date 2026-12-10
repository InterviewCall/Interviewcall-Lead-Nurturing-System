import type { SendResult } from '../send-error.js';

export const EMAIL_SENDER = Symbol('EMAIL_SENDER');

export interface OutgoingEmail {
    /** Our message id. SES repeats it in every delivery report. */
    messageRef: string;
    from: { name: string; email: string };
    replyTo?: string;
    configurationSet?: string;
    to: string;
    subject: string;
    html: string;
    text: string;
    /**
     * Goes into the List-Unsubscribe header, which gives mail apps their own unsubscribe button. Left out for mail
     * that is not a nurture message, such as a team member's welcome, which nobody can unsubscribe from.
     */
    unsubscribeUrl?: string;
}

export interface EmailSender {
    /** Resolves once the provider has accepted the email. Throws SendError otherwise. */
    send(email: OutgoingEmail): Promise<SendResult>;
}
