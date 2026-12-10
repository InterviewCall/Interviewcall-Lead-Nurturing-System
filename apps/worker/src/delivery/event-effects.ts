import type { DeliveryEventType } from '@app/contracts';
import { MessageStatus } from '@app/prisma';

/** The message is still on its way to the provider: a report about it can only have raced ahead of our own record. */
const NOT_SENT_YET: readonly MessageStatus[] = [
    MessageStatus.SCHEDULED,
    MessageStatus.QUEUED,
    MessageStatus.SENDING,
];

export const isTooEarly = (current: MessageStatus): boolean =>
    NOT_SENT_YET.includes(current);

/** Where each kind of report may move a message from. A status only ever moves forward. */
const MOVES: Partial<
    Record<
        DeliveryEventType,
        { to: MessageStatus; from: readonly MessageStatus[] }
    >
> = {
    // The provider says it went out: this settles a message we had marked "may or may not have gone".
    sent: { to: MessageStatus.SENT, from: [MessageStatus.UNKNOWN] },
    delivered: {
        to: MessageStatus.DELIVERED,
        from: [MessageStatus.SENT, MessageStatus.UNKNOWN],
    },
    // A bounce can follow a "delivered" from a server that accepted the mail and then gave up on it.
    bounced: {
        to: MessageStatus.BOUNCED,
        from: [
            MessageStatus.SENT,
            MessageStatus.UNKNOWN,
            MessageStatus.DELIVERED,
        ],
    },
    complained: {
        to: MessageStatus.COMPLAINED,
        from: [
            MessageStatus.SENT,
            MessageStatus.UNKNOWN,
            MessageStatus.DELIVERED,
            MessageStatus.BOUNCED,
        ],
    },
    rejected: {
        to: MessageStatus.FAILED,
        from: [MessageStatus.SENT, MessageStatus.UNKNOWN],
    },
    rendering_failed: {
        to: MessageStatus.FAILED,
        from: [MessageStatus.SENT, MessageStatus.UNKNOWN],
    },
    failed: {
        to: MessageStatus.FAILED,
        from: [MessageStatus.SENT, MessageStatus.UNKNOWN],
    },
};

/** The status a report moves a message to, or null when it leaves the status alone. */
export function statusAfter(
    current: MessageStatus,
    type: DeliveryEventType,
): MessageStatus | null {
    const move = MOVES[type];
    return move?.from.includes(current) ? move.to : null;
}

/** The statuses a report of this kind may move a message away from. Used to make the update itself conditional. */
export const movesFrom = (type: DeliveryEventType): MessageStatus[] => [
    ...(MOVES[type]?.from ?? []),
];

/** Reports that say the mail did not arrive, and so leave a reason on the message. */
export const FAILURE_TYPES: readonly DeliveryEventType[] = [
    'bounced',
    'complained',
    'rejected',
    'rendering_failed',
    'failed',
];
