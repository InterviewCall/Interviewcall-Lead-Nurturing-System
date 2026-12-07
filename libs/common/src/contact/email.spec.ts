import { maskEmail, normalizeEmail } from './email.js';

describe('email helpers', () => {
    it('cleans an address', () => {
        expect(normalizeEmail('  Priya.S@Example.COM ')).toBe(
            'priya.s@example.com',
        );
    });

    it.each([
        '',
        'nonsense',
        'a@b',
        'two@@example.com',
        'spaces in@example.com',
    ])('rejects %j', (raw) => {
        expect(normalizeEmail(raw)).toBeNull();
    });

    it('hides most of an address for logs', () => {
        expect(maskEmail('priya@example.com')).toBe('p***@example.com');
        expect(maskEmail('nonsense')).toBe('***');
    });
});
