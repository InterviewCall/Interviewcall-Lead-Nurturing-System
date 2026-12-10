import { blockedAddresses } from './import-blocking.js';

const entry = (
    channel: 'EMAIL' | 'WHATSAPP',
    reason: 'UNSUBSCRIBED' | 'COMPLAINED' | 'HARD_BOUNCE' | 'MANUAL',
) => ({ channel, reason }) as const;

describe('blockedAddresses', () => {
    const people = [{ email: 'a@example.com', phone: '+919876543210' }];

    it('blocks nothing when nobody is listed', () => {
        const result = blockedAddresses(people, new Map(), new Map());
        expect(result.emails.size).toBe(0);
        expect(result.phones.size).toBe(0);
    });

    it('blocks both channels when the email unsubscribed', () => {
        const result = blockedAddresses(
            people,
            new Map([['a@example.com', [entry('EMAIL', 'UNSUBSCRIBED')]]]),
            new Map(),
        );
        expect([...result.emails]).toEqual(['a@example.com']);
        expect([...result.phones]).toEqual(['+919876543210']);
    });

    it('blocks both channels when only the phone complained', () => {
        const result = blockedAddresses(
            people,
            new Map(),
            new Map([['+919876543210', [entry('WHATSAPP', 'COMPLAINED')]]]),
        );
        expect([...result.emails]).toEqual(['a@example.com']);
        expect([...result.phones]).toEqual(['+919876543210']);
    });

    it('blocks only email after a bounce, so WhatsApp carries on', () => {
        const result = blockedAddresses(
            people,
            new Map([['a@example.com', [entry('EMAIL', 'HARD_BOUNCE')]]]),
            new Map(),
        );
        expect([...result.emails]).toEqual(['a@example.com']);
        expect(result.phones.size).toBe(0);
    });

    it('blocks only that channel for a manual entry', () => {
        const result = blockedAddresses(
            people,
            new Map(),
            new Map([['+919876543210', [entry('WHATSAPP', 'MANUAL')]]]),
        );
        expect(result.emails.size).toBe(0);
        expect([...result.phones]).toEqual(['+919876543210']);
    });

    it('has no phone to block for a lead without one', () => {
        const result = blockedAddresses(
            [{ email: 'a@example.com', phone: null }],
            new Map([['a@example.com', [entry('EMAIL', 'UNSUBSCRIBED')]]]),
            new Map(),
        );
        expect([...result.emails]).toEqual(['a@example.com']);
        expect(result.phones.size).toBe(0);
    });
});
