import {
    signUnsubscribeToken,
    verifyUnsubscribeToken,
} from './unsubscribe-token.js';

const secret = 'a-test-secret-that-is-long-enough-0123456789';

describe('unsubscribe tokens', () => {
    it('round-trips the message id', () => {
        expect(
            verifyUnsubscribeToken(secret, signUnsubscribeToken(secret, 42)),
        ).toBe(42);
        expect(
            verifyUnsubscribeToken(secret, signUnsubscribeToken(secret, 0)),
        ).toBe(0);
    });

    it('rejects a token signed with another secret', () => {
        const token = signUnsubscribeToken(
            'another-secret-entirely-0123456789',
            7,
        );
        expect(verifyUnsubscribeToken(secret, token)).toBeNull();
    });

    it('rejects a token whose id was changed', () => {
        const [, sig] = signUnsubscribeToken(secret, 7).split('.');
        expect(verifyUnsubscribeToken(secret, `8.${sig}`)).toBeNull();
    });

    it.each(['', 'abc', '7.', '7.short', '-1.AAAAAAAAAAAAAAAAAAAAAAAAAAA'])(
        'rejects the malformed token %j',
        (token) => {
            expect(verifyUnsubscribeToken(secret, token)).toBeNull();
        },
    );

    it('refuses to sign a bad id', () => {
        expect(() => signUnsubscribeToken(secret, -1)).toThrow();
        expect(() => signUnsubscribeToken(secret, 1.5)).toThrow();
    });
});
