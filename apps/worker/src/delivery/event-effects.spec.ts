import { MessageStatus } from '@app/prisma';
import {
    FAILURE_TYPES,
    isTooEarly,
    movesFrom,
    statusAfter,
} from './event-effects.js';

const S = MessageStatus;

describe('statusAfter', () => {
    it('moves a sent message to delivered', () => {
        expect(statusAfter(S.SENT, 'delivered')).toBe(S.DELIVERED);
    });

    it('settles a message that "may or may not have gone" from the provider\'s word', () => {
        expect(statusAfter(S.UNKNOWN, 'delivered')).toBe(S.DELIVERED);
        expect(statusAfter(S.UNKNOWN, 'sent')).toBe(S.SENT);
        expect(statusAfter(S.UNKNOWN, 'bounced')).toBe(S.BOUNCED);
    });

    it('never moves backwards', () => {
        expect(statusAfter(S.DELIVERED, 'sent')).toBeNull();
        expect(statusAfter(S.BOUNCED, 'delivered')).toBeNull();
        expect(statusAfter(S.COMPLAINED, 'bounced')).toBeNull();
        expect(statusAfter(S.COMPLAINED, 'delivered')).toBeNull();
        expect(statusAfter(S.FAILED, 'delivered')).toBeNull();
    });

    it('lets a bounce or a complaint follow a delivery', () => {
        expect(statusAfter(S.DELIVERED, 'bounced')).toBe(S.BOUNCED);
        expect(statusAfter(S.DELIVERED, 'complained')).toBe(S.COMPLAINED);
        expect(statusAfter(S.BOUNCED, 'complained')).toBe(S.COMPLAINED);
    });

    it.each(['rejected', 'rendering_failed', 'failed'] as const)(
        'turns a sent message into a failure on %s',
        (type) => {
            expect(statusAfter(S.SENT, type)).toBe(S.FAILED);
            expect(statusAfter(S.DELIVERED, type)).toBeNull();
        },
    );

    it.each(['opened', 'clicked', 'delayed'] as const)(
        'leaves the status alone on %s',
        (type) => {
            for (const status of Object.values(S))
                expect(statusAfter(status, type)).toBeNull();
        },
    );

    it('does not touch a cancelled message', () => {
        for (const type of FAILURE_TYPES.concat(['delivered', 'sent']))
            expect(statusAfter(S.CANCELLED, type)).toBeNull();
    });
});

describe('movesFrom', () => {
    it('lists the statuses a report may move a message away from', () => {
        expect(movesFrom('delivered').sort()).toEqual(
            [S.SENT, S.UNKNOWN].sort(),
        );
        expect(movesFrom('opened')).toEqual([]);
    });
});

describe('isTooEarly', () => {
    it('is true while the message is on its way to the provider', () => {
        expect(isTooEarly(S.SCHEDULED)).toBe(true);
        expect(isTooEarly(S.QUEUED)).toBe(true);
        expect(isTooEarly(S.SENDING)).toBe(true);
    });

    it('is false once it has been sent, or ended otherwise', () => {
        for (const status of [
            S.SENT,
            S.DELIVERED,
            S.FAILED,
            S.BOUNCED,
            S.COMPLAINED,
            S.UNKNOWN,
            S.CANCELLED,
        ])
            expect(isTooEarly(status)).toBe(false);
    });
});
