import { IMPORT_OVERFLOW_KEY, type ImportMapping } from '@app/contracts';
import { fitNote, NOTE_MAX, parseImportRow } from './import-row.js';

const mapping: ImportMapping = [
    { header: 'Name', target: 'fullName' },
    { header: 'Email', target: 'email' },
    { header: 'Phone', target: 'phone' },
    { header: 'Notes', target: 'extra' },
];

describe('parseImportRow', () => {
    it('turns a good row into a lead with its extra columns', () => {
        const row = parseImportRow(
            {
                Name: 'Asha Rao',
                Email: 'ASHA@example.com',
                Phone: '9876543210',
                Notes: 'hot',
            },
            mapping,
        );
        expect(row).toMatchObject({
            ok: true,
            lead: { email: 'asha@example.com', phone: '+919876543210' },
            extra: { Notes: 'hot' },
            warnings: [],
        });
    });

    it('gives every problem of a bad row in one sentence', () => {
        expect(
            parseImportRow(
                { Name: '', Email: 'nope', Phone: '', Notes: '' },
                mapping,
            ),
        ).toEqual({
            ok: false,
            reason: 'Name is missing; Email is not valid; Phone number is missing',
        });
    });

    it('rejects a row that is longer than the header', () => {
        const row = parseImportRow(
            {
                Name: 'Asha Rao',
                Email: 'asha@example.com',
                Phone: '',
                Notes: '',
                [IMPORT_OVERFLOW_KEY]: 'x',
            },
            mapping,
        );
        expect(row.ok).toBe(false);
    });
});

describe('fitNote', () => {
    it('cuts a long note to the column size', () => {
        const note = fitNote('x'.repeat(900));
        expect(note).toHaveLength(NOTE_MAX);
        expect(note.endsWith('...')).toBe(true);
        expect(fitNote('short')).toBe('short');
    });
});
