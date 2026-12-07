import { maskPhone, normalizePhone } from './phone.js';

describe('normalizePhone', () => {
    it.each([
        ['9876543210', '+919876543210'],
        ['98765 43210', '+919876543210'],
        ['+91 98765-43210', '+919876543210'],
        ['919876543210', '+919876543210'],
        ['09876543210', '+919876543210'],
        ['0091 9876543210', '+919876543210'],
        ['(987) 654 3210', '+919876543210'],
        ['+1 415 555 0132', '+14155550132'],
        ['+44 7911 123456', '+447911123456'],
    ])('%s -> %s', (raw, expected) => {
        expect(normalizePhone(raw)).toBe(expected);
    });

    it.each([
        '',
        '   ',
        'abc',
        'call 9876543210',
        '12345',
        '1234567890', // not an Indian mobile prefix
        '+91 12345 67890',
        '+91 98765 4321', // one digit short
        '+0123456789',
        '+1234567890123456',
        '99999',
    ])('rejects %j', (raw) => {
        expect(normalizePhone(raw)).toBeNull();
    });

    it('uses the given default country code', () => {
        expect(normalizePhone('4155550132', '1')).toBe('+14155550132');
    });

    it('hides most of a number for logs', () => {
        expect(maskPhone('+919876543210')).toBe('+91******3210');
        expect(maskPhone('+12345')).toBe('***');
    });
});
