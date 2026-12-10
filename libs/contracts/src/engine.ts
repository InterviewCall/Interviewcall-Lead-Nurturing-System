/** The job that sends one scheduled message. The message row holds everything else. */
export interface SendMessageJob {
    messageId: number;
}

/**
 * The BullMQ job id of a message. Derived from the message id, so queueing the same message twice
 * (a dispatcher that ran again, a recovery) can only ever leave one job.
 */
export const sendJobId = (messageId: number): string => `message-${messageId}`;

/** A template sent to one address on its own. */
export interface TestSendJob {
    templateId: number;
    /** An email address for an email template, a phone number for a WhatsApp one. */
    to: string;
    /** The From line to use. Email only; the active profile is used when left out. */
    senderProfileId?: number;
    /** Fills the greeting. */
    firstName: string;
    /** Whose "why you are receiving this" footer to use. Email only. */
    leadSourceId?: number;
    requestedById: number;
}

/** What a finished test send reports back to the API that is waiting for it. */
export interface TestSendResult {
    providerMessageId: string;
}

/** Longest the API waits for a test send before telling the person it is still queued. */
export const TEST_SEND_WAIT_MS = 20_000;

/**
 * Email a new team member their temporary password. Handled by the worker, which owns the email provider, so the
 * API never needs AWS credentials. The user's name, address and role are read from the database when it runs.
 */
export interface TeamWelcomeJob {
    userId: number;
    /** The admin who added them, named in the email. */
    invitedById: number;
    /**
     * In clear, because the email has to say it. The job is removed as soon as it succeeds and a few minutes after
     * it fails, and the worker refuses one that is more than TEAM_WELCOME_MAX_AGE_MS old.
     */
    temporaryPassword: string;
    /** When the job was queued, in epoch milliseconds. */
    queuedAt: number;
}

export interface TeamWelcomeResult {
    providerMessageId: string;
}

/** Longest the API waits for the welcome email before telling the admin it is still queued. */
export const TEAM_WELCOME_WAIT_MS = 8_000;

/** A welcome email that has waited this long is not sent: the password is stale and the person has moved on. */
export const TEAM_WELCOME_MAX_AGE_MS = 24 * 3600 * 1000;
