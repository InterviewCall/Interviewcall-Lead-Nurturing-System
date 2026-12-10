/**
 * The SES message tag that carries our own message id. SES repeats a message's tags in every delivery event,
 * which is how a "delivered" or "bounced" report finds the row it belongs to.
 */
export const SES_MESSAGE_TAG = 'messageRef';

/** Letters, digits, - and _ only: what SES accepts in a tag value. */
export const MESSAGE_REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Something a provider reported about a message we sent. */
export const DELIVERY_EVENT_TYPES = [
    'sent',
    'delivered',
    'delayed',
    'bounced',
    'complained',
    'rejected',
    'rendering_failed',
    'opened',
    'clicked',
    /** WhatsApp: the provider could not deliver it. */
    'failed',
] as const;

export type DeliveryEventType = (typeof DELIVERY_EVENT_TYPES)[number];
