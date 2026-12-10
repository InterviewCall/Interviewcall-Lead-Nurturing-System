import { IMPORT_OVERFLOW_KEY, type ImportMapping } from '@app/contracts';
import {
    mapRow,
    mappingProblems,
    suggestMapping,
    unmappedRequired,
} from './import-columns.js';

const targets = (mapping: ImportMapping) =>
    Object.fromEntries(mapping.map((column) => [column.header, column.target]));

describe('suggestMapping', () => {
    it('recognises the headers of the WorkR admin export', () => {
        const headers = [
            'fullName',
            'email',
            'phoneNo',
            'graduationYear',
            'currentCtc',
            'currentCompany',
            'domain',
            'leadCapturedAt',
        ];
        expect(targets(suggestMapping(headers))).toEqual({
            fullName: 'fullName',
            email: 'email',
            phoneNo: 'phone',
            graduationYear: 'graduationYear',
            currentCtc: 'ctc',
            currentCompany: 'company',
            domain: 'domain',
            leadCapturedAt: 'ignore',
        });
    });

    it('recognises other common spellings, ignoring case, spaces and punctuation', () => {
        const mapping = suggestMapping([
            'Name',
            'E-mail Address',
            'Mobile Number',
            'Year of Graduation',
            'Company Name',
        ]);
        expect(mapping.map((column) => column.target)).toEqual([
            'fullName',
            'email',
            'phone',
            'graduationYear',
            'company',
        ]);
    });

    it('gives a field to the first column that names it', () => {
        const mapping = suggestMapping([
            'Name',
            'Full Name',
            'Email',
            'Phone',
            'Mobile',
        ]);
        expect(mapping.map((column) => column.target)).toEqual([
            'fullName',
            'ignore',
            'email',
            'phone',
            'ignore',
        ]);
    });

    it('keeps the order of the columns', () => {
        const headers = ['z', 'a', 'email', 'm'];
        expect(suggestMapping(headers).map((column) => column.header)).toEqual(
            headers,
        );
    });
});

describe('mappingProblems', () => {
    const headers = ['Name', 'Email', 'Phone', 'Notes'];
    const good: ImportMapping = [
        { header: 'Name', target: 'fullName' },
        { header: 'Email', target: 'email' },
        { header: 'Phone', target: 'phone' },
        { header: 'Notes', target: 'extra' },
    ];

    it('accepts a complete mapping', () => {
        expect(mappingProblems(good, headers)).toEqual([]);
    });

    it('asks for a name, an email and a phone', () => {
        const mapping: ImportMapping = good.map((column) => ({
            ...column,
            target: 'ignore',
        }));
        expect(mappingProblems(mapping, headers)).toEqual([
            'No column is mapped to Name',
            'No column is mapped to Email',
            'No column is mapped to Phone',
        ]);
        expect(unmappedRequired(mapping)).toEqual([
            'fullName',
            'email',
            'phone',
        ]);
    });

    it('does not let two columns fill one field', () => {
        const mapping: ImportMapping = [
            { header: 'Name', target: 'fullName' },
            { header: 'Email', target: 'email' },
            { header: 'Phone', target: 'phone' },
            { header: 'Notes', target: 'email' },
        ];
        expect(mappingProblems(mapping, headers)).toEqual([
            'Email is filled by 2 columns; choose one',
        ]);
    });

    it('rejects columns the file does not have and columns left out', () => {
        const mapping: ImportMapping = [
            { header: 'Name', target: 'fullName' },
            { header: 'Email', target: 'email' },
            { header: 'Phone', target: 'phone' },
            { header: 'City', target: 'company' },
        ];
        expect(mappingProblems(mapping, headers)).toEqual([
            '"City" is not a column of this file',
            '"Notes" has no mapping',
        ]);
    });

    it('rejects a column mapped twice', () => {
        const mapping: ImportMapping = [
            ...good,
            { header: 'Name', target: 'ignore' },
        ];
        expect(mappingProblems(mapping, headers)).toContain(
            '"Name" is mapped more than once',
        );
    });
});

describe('mapRow', () => {
    const mapping: ImportMapping = [
        { header: 'Name', target: 'fullName' },
        { header: 'Email', target: 'email' },
        { header: 'Notes', target: 'extra' },
        { header: 'Skip', target: 'ignore' },
    ];

    it('sends each cell where its column goes', () => {
        const row = mapRow(
            { Name: 'Asha', Email: 'a@b.co', Notes: ' hi ', Skip: 'x' },
            mapping,
        );
        expect(row.input).toEqual({ fullName: 'Asha', email: 'a@b.co' });
        expect(row.extra).toEqual({ Notes: 'hi' });
        expect(row.overflow).toBe(false);
    });

    it('leaves blank extra cells out and flags a row with too many cells', () => {
        const row = mapRow(
            {
                Name: 'Asha',
                Email: 'a@b.co',
                Notes: ' ',
                [IMPORT_OVERFLOW_KEY]: 'oops',
            },
            mapping,
        );
        expect(row.extra).toEqual({});
        expect(row.overflow).toBe(true);
    });
});
