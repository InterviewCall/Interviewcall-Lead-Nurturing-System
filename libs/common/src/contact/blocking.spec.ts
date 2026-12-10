import { blockedChannels } from './blocking.js';

describe('blockedChannels', () => {
    it('blocks nothing without entries', () => {
        expect(blockedChannels([])).toEqual({ EMAIL: false, WHATSAPP: false });
    });

    it('lets a hard bounce block only its own channel', () => {
        expect(
            blockedChannels([{ channel: 'EMAIL', reason: 'HARD_BOUNCE' }]),
        ).toEqual({ EMAIL: true, WHATSAPP: false });
    });

    it('lets a manual entry block only its own channel', () => {
        expect(
            blockedChannels([{ channel: 'WHATSAPP', reason: 'MANUAL' }]),
        ).toEqual({ EMAIL: false, WHATSAPP: true });
    });

    it.each(['UNSUBSCRIBED', 'COMPLAINED'] as const)(
        'blocks both channels after %s',
        (reason) => {
            expect(blockedChannels([{ channel: 'EMAIL', reason }])).toEqual({
                EMAIL: true,
                WHATSAPP: true,
            });
        },
    );
});
