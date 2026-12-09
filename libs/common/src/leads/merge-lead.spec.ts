import type { LeadDetails } from './lead-input.js';
import {
    asExtra,
    fillBlanks,
    leadChanges,
    type StoredLeadDetails,
} from './merge-lead.js';

const stored: StoredLeadDetails = {
    fullName: 'Asha Rao',
    email: 'asha@example.com',
    phone: '+919876543210',
    company: 'Acme',
    ctc: null,
    graduationYear: 2022,
    domain: null,
    extra: { Notes: 'old' },
};
const incoming = (overrides: Partial<LeadDetails> = {}): LeadDetails => ({
    fullName: 'Asha Rao',
    email: 'asha@example.com',
    phone: null,
    company: null,
    ctc: null,
    graduationYear: null,
    domain: null,
    ...overrides,
});

describe('leadChanges', () => {
    it('is null when the upload brings nothing new', () => {
        expect(leadChanges(stored, incoming(), {})).toBeNull();
        expect(
            leadChanges(stored, incoming({ phone: '+919876543210' }), {
                Notes: 'old',
            }),
        ).toBeNull();
    });

    it('takes what the upload says, and only that', () => {
        const changes = leadChanges(
            stored,
            incoming({ fullName: 'Asha R', ctc: '10 LPA', company: 'New Co' }),
            {},
        );
        expect(changes).toEqual({
            fullName: 'Asha R',
            ctc: '10 LPA',
            company: 'New Co',
        });
    });

    it('never erases a value because the upload left it blank', () => {
        const changes = leadChanges(
            stored,
            incoming({ domain: 'Backend' }),
            {},
        );
        expect(changes).toEqual({ domain: 'Backend' });
        expect(changes).not.toHaveProperty('phone');
        expect(changes).not.toHaveProperty('company');
    });

    it('merges extra columns over the ones already kept', () => {
        expect(
            leadChanges(stored, incoming(), { Notes: 'new', City: 'Pune' }),
        ).toEqual({
            extra: { Notes: 'new', City: 'Pune' },
        });
    });
});

describe('fillBlanks', () => {
    it('keeps the first row and fills only its blanks from the second', () => {
        const first = {
            lead: incoming({ company: 'First Co' }),
            extra: { A: '1' },
        };
        const second = {
            lead: incoming({
                fullName: 'Someone Else',
                company: 'Second Co',
                phone: '+919876543210',
            }),
            extra: { A: '2', B: '3' },
        };
        const merged = fillBlanks(first, second);
        expect(merged.lead.fullName).toBe('Asha Rao');
        expect(merged.lead.company).toBe('First Co');
        expect(merged.lead.phone).toBe('+919876543210');
        expect(merged.extra).toEqual({ A: '1', B: '3' });
    });
});

describe('asExtra', () => {
    it('reads what the database holds, and nothing else', () => {
        expect(asExtra({ a: 'x', b: 1 })).toEqual({ a: 'x' });
        expect(asExtra({})).toBeNull();
        expect(asExtra(null)).toBeNull();
        expect(asExtra(['x'])).toBeNull();
        expect(asExtra('x')).toBeNull();
    });
});
