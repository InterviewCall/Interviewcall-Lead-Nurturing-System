import { csvCell, toCsv } from './write-csv.js';

describe('csvCell', () => {
    it('quotes only what needs it', () => {
        expect(csvCell('plain')).toBe('plain');
        expect(csvCell('a,b')).toBe('"a,b"');
        expect(csvCell('say "hi"')).toBe('"say ""hi"""');
        expect(csvCell('two\nlines')).toBe('"two\nlines"');
    });

    it.each([
        '=HYPERLINK("http://evil","x")',
        '@SUM(A1)',
        '+cmd|calc',
        '-2+3+cmd',
        '\tx',
    ])('stops %j from being read as a formula', (value) => {
        expect(csvCell(value).replace(/^"/, '').startsWith("'")).toBe(true);
    });

    it('leaves phone numbers and plain numbers alone', () => {
        expect(csvCell('+91 98765 43210')).toBe('+91 98765 43210');
        expect(csvCell('+919876543210')).toBe('+919876543210');
        expect(csvCell('-5')).toBe('-5');
        expect(csvCell('(022) 2345-6789')).toBe('(022) 2345-6789');
    });
});

describe('toCsv', () => {
    it('starts with a BOM so Excel reads UTF-8, and uses Windows line endings', () => {
        expect(
            toCsv([
                ['Row', 'Problem'],
                ['2', 'Email is missing'],
            ]),
        ).toBe('﻿Row,Problem\r\n2,Email is missing\r\n');
    });
});
