import { IMPORT_LIMITS, IMPORT_OVERFLOW_KEY } from '@app/contracts';
import { CsvFileError, parseCsv } from './parse-csv.js';

const csv = (text: string) => parseCsv(Buffer.from(text, 'utf8'));
const failure = (input: Buffer | string) => {
    try {
        parseCsv(
            typeof input === 'string' ? Buffer.from(input, 'utf8') : input,
        );
    } catch (error) {
        expect(error).toBeInstanceOf(CsvFileError);
        return (error as Error).message;
    }
    throw new Error('expected the file to be refused');
};

describe('parseCsv', () => {
    it('reads headers and rows, with the line each row is on', () => {
        const parsed = csv(
            'Name,Email\nAsha,asha@example.com\nRavi,ravi@example.com\n',
        );
        expect(parsed.headers).toEqual(['Name', 'Email']);
        expect(parsed.rows).toEqual([
            { rowNumber: 2, raw: { Name: 'Asha', Email: 'asha@example.com' } },
            { rowNumber: 3, raw: { Name: 'Ravi', Email: 'ravi@example.com' } },
        ]);
    });

    it('handles a BOM, Windows line endings and quoted values with commas, quotes and line breaks', () => {
        const parsed = csv(
            '﻿Name,Email,Notes\r\n"Rao, Asha",asha@example.com,"said ""hi""\r\nthen left"\r\n',
        );
        expect(parsed.headers).toEqual(['Name', 'Email', 'Notes']);
        expect(parsed.rows[0]?.raw).toEqual({
            Name: 'Rao, Asha',
            Email: 'asha@example.com',
            Notes: 'said "hi"\r\nthen left',
        });
    });

    it('numbers rows by their line, skipping blank lines and empty rows', () => {
        const parsed = csv(
            'Name,Email\n\nAsha,asha@example.com\n,\nRavi,ravi@example.com\n',
        );
        expect(parsed.rows.map((row) => row.rowNumber)).toEqual([3, 5]);
    });

    it.each([
        ['semicolons', 'Name;Email\nAsha;asha@example.com\n'],
        ['tabs', 'Name\tEmail\nAsha\tasha@example.com\n'],
    ])('reads a file separated by %s', (_label, text) => {
        expect(csv(text).rows[0]?.raw).toEqual({
            Name: 'Asha',
            Email: 'asha@example.com',
        });
    });

    it('does not mistake a comma inside quotes for the separator', () => {
        const parsed = csv(
            '"Last, First";Email\n"Rao, Asha";asha@example.com\n',
        );
        expect(parsed.headers).toEqual(['Last, First', 'Email']);
    });

    it('trims cells and fills short rows with blanks', () => {
        const parsed = csv('Name,Email,Phone\n  Asha  , asha@example.com\n');
        expect(parsed.rows[0]?.raw).toEqual({
            Name: 'Asha',
            Email: 'asha@example.com',
            Phone: '',
        });
    });

    it('keeps cells beyond the header apart so the row can be rejected', () => {
        const parsed = csv('Name,Email\nRao, Asha,asha@example.com\n');
        expect(parsed.rows[0]?.raw).toEqual({
            Name: 'Rao',
            Email: 'Asha',
            [IMPORT_OVERFLOW_KEY]: 'asha@example.com',
        });
    });

    it('names blank and repeated columns so each can be told apart', () => {
        const parsed = csv('Name,,Phone,phone,#overflow\nAsha,x,1,2,3\n');
        expect(parsed.headers).toEqual([
            'Name',
            'Column 2',
            'Phone',
            'phone (2)',
            '#overflow (column)',
        ]);
    });

    describe('refuses', () => {
        it('an empty file', () => {
            expect(failure('')).toBe('The file is empty');
        });

        it('a file with no rows below the header', () => {
            expect(failure('Name,Email\n')).toMatch(/no leads below/);
            expect(failure('\n\n')).toMatch(/no rows/);
        });

        it('an Excel workbook', () => {
            const zip = Buffer.from([
                0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00,
            ]);
            expect(failure(zip)).toMatch(/Excel file.*CSV UTF-8/);
        });

        it('text that is not UTF-8', () => {
            expect(
                failure(
                    Buffer.from(
                        'Name,Email\nJos\xe9,j@example.com\n',
                        'latin1',
                    ),
                ),
            ).toMatch(/not UTF-8/);
        });

        it('binary data', () => {
            expect(failure('Name,Email\u0000\nAsha,a@b.co')).toMatch(
                /does not look like a CSV/,
            );
        });

        it('a first row that is a lead rather than column names', () => {
            expect(
                failure('Asha,asha@example.com\nRavi,ravi@example.com\n'),
            ).toMatch(/first row looks like a lead/);
        });

        it('a quote that is never closed, without repeating the data back', () => {
            const message = failure('Name,Email\n"Asha,asha@example.com\n');
            expect(message).toBe('A quote opened on line 2 is never closed');
        });

        it('a quote in the middle of a value', () => {
            const message = failure('Name,Email\nAsha "A" Rao,a@b.co\n');
            expect(message).toMatch(
                /^A value on line 2 has a quote in the middle of it/,
            );
            expect(message).not.toContain('Asha');
        });

        it('too many rows', () => {
            const rows = Array.from(
                { length: IMPORT_LIMITS.maxRows + 1 },
                (_, i) => `Lead ${i},lead${i}@example.com`,
            );
            expect(failure(`Name,Email\n${rows.join('\n')}\n`)).toMatch(
                /more than 10,000 rows/,
            );
        });

        it('too many columns', () => {
            const headers = Array.from(
                { length: IMPORT_LIMITS.maxColumns + 1 },
                (_, i) => `c${i}`,
            );
            expect(
                failure(`${headers.join(',')}\n${headers.join(',')}\n`),
            ).toMatch(/more than 50 columns/);
        });

        it('a value that is far too long', () => {
            expect(failure(`Name,Email\n${'x'.repeat(1001)},a@b.co\n`)).toMatch(
                /Row 2 has a value longer/,
            );
        });
    });

    it('accepts exactly the row limit', () => {
        const rows = Array.from(
            { length: IMPORT_LIMITS.maxRows },
            (_, i) => `Lead ${i},lead${i}@example.com`,
        );
        expect(csv(`Name,Email\n${rows.join('\n')}\n`).rows).toHaveLength(
            IMPORT_LIMITS.maxRows,
        );
    });
});
