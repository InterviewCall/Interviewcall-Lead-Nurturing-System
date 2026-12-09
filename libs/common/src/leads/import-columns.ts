import {
    IMPORT_OVERFLOW_KEY,
    IMPORT_TARGETS,
    LEAD_FIELDS,
    REQUIRED_LEAD_FIELDS,
    type ImportMapping,
    type ImportRawRow,
    type ImportTarget,
    type LeadField,
} from '@app/contracts';
import type { LeadInput } from './lead-input.js';
import type { LeadExtra } from './merge-lead.js';

/**
 * Header names people and exports use, written without case, spaces or punctuation.
 * The first group is the WorkR admin export; the rest are what other lists tend to call the same thing.
 */
const ALIASES: Record<LeadField, string[]> = {
    fullName: [
        'fullname',
        'name',
        'candidatename',
        'studentname',
        'leadname',
        'customername',
    ],
    email: [
        'email',
        'emailid',
        'emailaddress',
        'mail',
        'mailid',
        'candidateemail',
        'leademail',
    ],
    phone: [
        'phoneno',
        'phone',
        'phonenumber',
        'mobile',
        'mobileno',
        'mobilenumber',
        'whatsapp',
        'whatsappnumber',
        'whatsappno',
        'contact',
        'contactno',
        'contactnumber',
        'candidatephone',
    ],
    company: [
        'currentcompany',
        'company',
        'companyname',
        'organization',
        'organisation',
        'employer',
    ],
    ctc: ['currentctc', 'ctc', 'salary', 'currentsalary'],
    graduationYear: [
        'graduationyear',
        'yearofgraduation',
        'passoutyear',
        'passingyear',
        'yearofpassing',
        'gradyear',
    ],
    domain: ['domain', 'jobdomain', 'techdomain'],
};

const FIELD_BY_ALIAS = new Map<string, LeadField>(
    LEAD_FIELDS.flatMap((field) =>
        ALIASES[field].map((alias) => [alias, field] as const),
    ),
);

const normalizeHeader = (header: string) =>
    header.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * A first guess at where each column goes. A field is given to the first column that names it;
 * every other column is ignored until the person sends it to `extra` or to a field.
 */
export function suggestMapping(headers: string[]): ImportMapping {
    const taken = new Set<LeadField>();
    return headers.map((header) => {
        const field = FIELD_BY_ALIAS.get(normalizeHeader(header));
        if (field && !taken.has(field)) {
            taken.add(field);
            return { header, target: field };
        }
        return { header, target: 'ignore' as ImportTarget };
    });
}

const LABELS: Record<LeadField, string> = {
    fullName: 'Name',
    email: 'Email',
    phone: 'Phone',
    company: 'Company',
    ctc: 'CTC',
    graduationYear: 'Graduation year',
    domain: 'Domain',
};

/** What is wrong with a mapping for this file's headers, in words for the person choosing it. */
export function mappingProblems(
    mapping: ImportMapping,
    headers: string[],
): string[] {
    const problems: string[] = [];
    const known = new Set(headers);
    const seen = new Set<string>();

    for (const column of mapping) {
        if (!known.has(column.header)) {
            problems.push(`"${column.header}" is not a column of this file`);
        } else if (seen.has(column.header)) {
            problems.push(`"${column.header}" is mapped more than once`);
        }
        seen.add(column.header);
        if (!IMPORT_TARGETS.includes(column.target)) {
            problems.push(`"${column.header}" cannot go to "${column.target}"`);
        }
    }
    for (const header of headers) {
        if (!seen.has(header)) problems.push(`"${header}" has no mapping`);
    }

    for (const field of LEAD_FIELDS) {
        const sources = mapping.filter((column) => column.target === field);
        if (sources.length > 1) {
            problems.push(
                `${LABELS[field]} is filled by ${sources.length} columns; choose one`,
            );
        }
    }
    for (const field of REQUIRED_LEAD_FIELDS) {
        if (!mapping.some((column) => column.target === field)) {
            problems.push(`No column is mapped to ${LABELS[field]}`);
        }
    }
    return problems;
}

/** The required lead fields that no column is mapped to. */
export function unmappedRequired(mapping: ImportMapping): LeadField[] {
    return REQUIRED_LEAD_FIELDS.filter(
        (field) => !mapping.some((column) => column.target === field),
    );
}

export interface MappedRow {
    input: LeadInput;
    extra: LeadExtra;
    /** The row had cells beyond its last header. */
    overflow: boolean;
}

/** Applies a mapping to one row as the file had it. */
export function mapRow(raw: ImportRawRow, mapping: ImportMapping): MappedRow {
    const input: LeadInput = {};
    const extra: LeadExtra = {};
    for (const { header, target } of mapping) {
        const value = raw[header];
        if (target === 'ignore' || typeof value !== 'string') continue;
        if (target === 'extra') {
            const text = value.trim();
            if (text) extra[header] = text;
        } else {
            input[target] = value;
        }
    }
    return { input, extra, overflow: Boolean(raw[IMPORT_OVERFLOW_KEY]) };
}
