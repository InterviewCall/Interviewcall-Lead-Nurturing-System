import { parseLeadInput } from './lead-input.js';

const ok = (input: Record<string, unknown>) => {
    const result = parseLeadInput(input);
    if (!result.ok)
        throw new Error(`expected ok: ${JSON.stringify(result.issues)}`);
    return result;
};
const messages = (input: Record<string, unknown>) => {
    const result = parseLeadInput(input);
    if (result.ok) throw new Error('expected a failure');
    return result.issues.map((issue) => `${issue.field}: ${issue.message}`);
};

describe('parseLeadInput', () => {
    it('cleans a complete lead', () => {
        const { lead, warnings } = ok({
            fullName: '  priya   SHARMA ',
            email: ' Priya.Sharma@Example.COM ',
            phone: '98765 43210',
            company: ' Acme  Corp ',
            ctc: '12 LPA',
            graduationYear: '2022',
            domain: 'Backend',
        });
        expect(lead).toEqual({
            fullName: 'priya SHARMA',
            email: 'priya.sharma@example.com',
            phone: '+919876543210',
            company: 'Acme Corp',
            ctc: '12 LPA',
            graduationYear: 2022,
            domain: 'Backend',
        });
        expect(warnings).toEqual([]);
    });

    it('needs a name, an email and a phone, and leaves the rest empty', () => {
        const { lead, warnings } = ok({
            fullName: 'Asha Rao',
            email: 'asha@example.com',
            phone: '9876543210',
        });
        expect(lead.phone).toBe('+919876543210');
        expect(lead.company).toBeNull();
        expect(lead.graduationYear).toBeNull();
        expect(warnings).toEqual([]);
    });

    it('reports every problem with the name, email and phone at once', () => {
        expect(messages({})).toEqual([
            'fullName: Name is missing',
            'email: Email is missing',
            'phone: Phone number is missing',
        ]);
        expect(
            messages({ fullName: 'A', email: 'not-an-email', phone: '123' }),
        ).toEqual([
            'fullName: Name is too short',
            'email: Email is not valid',
            'phone: Phone number is not a usable mobile number',
        ]);
        expect(
            messages({
                fullName: '1234',
                email: 'a@b.co',
                phone: '9876543210',
            }),
        ).toEqual(['fullName: Name has no letters']);
        expect(
            messages({
                fullName: 'x'.repeat(151),
                email: 'a@b.co',
                phone: '9876543210',
            }),
        ).toEqual(['fullName: Name is longer than 150 characters']);
    });

    it('refuses a lead without a phone, or with one that cannot be used', () => {
        expect(
            messages({ fullName: 'Asha Rao', email: 'asha@example.com' }),
        ).toEqual(['phone: Phone number is missing']);
        expect(
            messages({
                fullName: 'Asha Rao',
                email: 'asha@example.com',
                phone: '12345',
            }),
        ).toEqual(['phone: Phone number is not a usable mobile number']);
        expect(
            messages({
                fullName: 'Asha Rao',
                email: 'asha@example.com',
                phone: 'call me',
            }),
        ).toEqual(['phone: Phone number is not a usable mobile number']);
    });

    it('can leave the phone optional for an edit of a lead that has none', () => {
        const base = { fullName: 'Asha Rao', email: 'asha@example.com' };
        const empty = parseLeadInput(base, { requirePhone: false });
        expect(empty.ok && empty.lead.phone).toBeNull();
        expect(empty.ok && empty.warnings).toEqual([]);
        const unusable = parseLeadInput(
            { ...base, phone: '12345' },
            { requirePhone: false },
        );
        expect(unusable.ok && unusable.lead.phone).toBeNull();
        expect(unusable.ok && unusable.warnings).toEqual([
            'Phone number is not a usable mobile number, so WhatsApp will be skipped',
        ]);
    });

    it('applies the default country code only when asked to', () => {
        const input = {
            fullName: 'Asha Rao',
            email: 'asha@example.com',
            phone: '4155550132',
        };
        expect(messages(input)).toEqual([
            'phone: Phone number is not a usable mobile number',
        ]);
        const result = parseLeadInput(input, { defaultCountryCode: '1' });
        expect(result.ok && result.lead.phone).toBe('+14155550132');
    });

    it('drops an optional value that is wrong instead of rejecting the lead', () => {
        const { lead, warnings } = ok({
            fullName: 'Asha Rao',
            email: 'asha@example.com',
            phone: '9876543210',
            company: 'x'.repeat(151),
            graduationYear: 'soon',
            domain: 'd'.repeat(101),
            ctc: 'c'.repeat(51),
        });
        expect(lead.company).toBeNull();
        expect(lead.graduationYear).toBeNull();
        expect(lead.domain).toBeNull();
        expect(lead.ctc).toBeNull();
        expect(warnings).toHaveLength(4);
    });

    it.each([
        ['2024', 2024],
        [2024, 2024],
        ['2024.0', 2024],
        ['1999', 1999],
    ])('reads graduation year %j as %j', (value, expected) => {
        expect(
            ok({
                fullName: 'Asha Rao',
                email: 'a@b.co',
                phone: '9876543210',
                graduationYear: value,
            }).lead.graduationYear,
        ).toBe(expected);
    });

    it.each(['1899', '2100', '24', '2024.5', 'twenty'])(
        'does not accept %j as a graduation year',
        (value) => {
            const { lead, warnings } = ok({
                fullName: 'Asha Rao',
                email: 'a@b.co',
                phone: '9876543210',
                graduationYear: value,
            });
            expect(lead.graduationYear).toBeNull();
            expect(warnings).toHaveLength(1);
        },
    );

    it('turns control characters into spaces', () => {
        expect(
            ok({
                fullName: 'Asha\u0000\tRao\n',
                email: 'a@b.co',
                phone: '9876543210',
            }).lead.fullName,
        ).toBe('Asha Rao');
    });
});
