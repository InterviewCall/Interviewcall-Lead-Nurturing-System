import type { DeliveryEventType } from './delivery.js';

export type EventProvider = 'ses' | 'aisensy';

/**
 * One report from a provider about a message we sent, as the API hands it to the worker. The API checks that
 * it is genuine and reads it; the worker decides what it changes.
 */
export interface ProviderEventJob {
    provider: EventProvider;
    /**
     * Identifies the report, so a provider that sends it twice changes nothing twice. Letters, digits and
     * dashes only: it is also the BullMQ job id.
     */
    eventId: string;
    /** SES: our own message reference, from the tag set when the email was sent. */
    messageRef?: string | undefined;
    /**
     * The ids the provider's report may use for the message: AiSensy says which of its own ids it is
     * talking about in more than one way, so a report finds its message by any of them.
     */
    providerMessageIds?: string[] | undefined;
    type: DeliveryEventType;
    detail: string | null;
    /** ISO time the provider says it happened. */
    at: string;
    /** Bounces only: the address itself is bad. */
    permanent?: boolean | undefined;
    /** The report as received, kept on the message for anyone who needs to see it. */
    payload?: unknown;
}
