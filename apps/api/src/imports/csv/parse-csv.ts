import {
    IMPORT_LIMITS,
    IMPORT_OVERFLOW_KEY,
    type ImportRawRow,
} from '@app/contracts';
import { CsvError, parse } from 'csv-parse/sync';

/** The upload cannot be used, for a reason the person can fix. The message says what to do. */
export class CsvFileError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CsvFileError';
    }
}

export interface ParsedCsvRow {
    /** The line the row ends on, so it matches the row number a spreadsheet or editor shows. */
    rowNumber: number;
    raw: ImportRawRow;
}

export interface ParsedCsv {
    headers: string[];
    rows: ParsedCsvRow[];
}

const DELIMITERS = [',', ';', '\t'] as const;

/** A spreadsheet in other languages saves "CSV" with ; or tabs, so use whichever the header line has most of. */
function detectDelimiter(text: string): string {
    const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
    let best: string = ',';
    let bestCount = 0;
    for (const delimiter of DELIMITERS) {
        let count = 0;
        let quoted = false;
        for (const char of firstLine) {
            if (char === '"') quoted = !quoted;
            else if (!quoted && char === delimiter) count++;
        }
        if (count > bestCount) {
            best = delimiter;
            bestCount = count;
        }
    }
    return best;
}

function decode(buffer: Buffer): string {
    if (buffer.length === 0) throw new CsvFileError('The file is empty');

    const zip = buffer
        .subarray(0, 4)
        .equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const oldExcel = buffer
        .subarray(0, 4)
        .equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    if (zip || oldExcel) {
        throw new CsvFileError(
            'This is an Excel file, not a CSV. In Excel choose Save As and pick "CSV UTF-8", then upload that file',
        );
    }

    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        throw new CsvFileError(
            'The file is not UTF-8, so names would come out garbled. In Excel choose Save As and pick "CSV UTF-8", then upload that file',
        );
    }
    if (text.includes('\u0000')) {
        throw new CsvFileError('This does not look like a CSV file');
    }
    return text.replace(/^﻿/, '');
}

/** Blank names become "Column 3"; a name used twice becomes "Phone (2)"; so every column can be told apart. */
function cleanHeaders(cells: string[]): string[] {
    const seen = new Set<string>();
    return cells.map((cell, index) => {
        let name = cell.replace(/\s+/g, ' ').trim() || `Column ${index + 1}`;
        if (name === IMPORT_OVERFLOW_KEY) name = `${name} (column)`;
        if (name.length > IMPORT_LIMITS.maxHeaderLength) {
            throw new CsvFileError(
                `Column ${index + 1} has a name longer than ${IMPORT_LIMITS.maxHeaderLength} characters. Is the first row the column names?`,
            );
        }
        let unique = name;
        for (let n = 2; seen.has(unique.toLowerCase()); n++)
            unique = `${name} (${n})`;
        seen.add(unique.toLowerCase());
        return unique;
    });
}

/** What csv-parse found wrong, without echoing the person's data back at them. */
function describe(error: CsvError): string {
    const line = error.lines ? ` on line ${error.lines}` : '';
    switch (error.code) {
        case 'INVALID_OPENING_QUOTE':
            return `A value${line} has a quote in the middle of it. Put the whole value in quotes and write each quote inside it twice`;
        case 'CSV_QUOTE_NOT_CLOSED':
            return `A quote opened${line} is never closed`;
        case 'CSV_NON_TRIMABLE_CHAR_AFTER_CLOSING_QUOTE':
            return `Text follows a closing quote${line}. A quote inside a value must be written twice`;
        default:
            return `The file could not be read as CSV${line}`;
    }
}

/**
 * Reads an uploaded CSV into a header and rows, or says what is wrong with the file.
 * Fully empty lines and rows are skipped. Nothing here knows what the columns mean.
 */
export function parseCsv(buffer: Buffer): ParsedCsv {
    const text = decode(buffer);

    let records: { record: string[]; info: { lines: number } }[];
    try {
        // With `info` the parser returns { record, info } pairs, which its typings do not describe.
        records = parse(text, {
            delimiter: detectDelimiter(text),
            relax_column_count: true,
            skip_empty_lines: true,
            skip_records_with_empty_values: true,
            info: true,
            columns: false,
        }) as unknown as typeof records;
    } catch (error) {
        if (error instanceof CsvError) throw new CsvFileError(describe(error));
        throw error;
    }

    const [head, ...body] = records;
    if (!head) throw new CsvFileError('The file has no rows');
    if (head.record.length > IMPORT_LIMITS.maxColumns) {
        throw new CsvFileError(
            `The file has more than ${IMPORT_LIMITS.maxColumns} columns`,
        );
    }
    if (head.record.some((cell) => cell.includes('@'))) {
        throw new CsvFileError(
            'The first row looks like a lead, not column names. Add a row of column names above it',
        );
    }
    if (body.length === 0) {
        throw new CsvFileError(
            'The file has column names but no leads below them',
        );
    }
    if (body.length > IMPORT_LIMITS.maxRows) {
        throw new CsvFileError(
            `The file has more than ${IMPORT_LIMITS.maxRows.toLocaleString('en-US')} rows. Split it and upload the parts one at a time`,
        );
    }

    const headers = cleanHeaders(head.record);
    const rows = body.map(({ record, info }): ParsedCsvRow => {
        const raw: ImportRawRow = {};
        headers.forEach((header, index) => {
            raw[header] = (record[index] ?? '').trim();
        });
        const overflow = record
            .slice(headers.length)
            .map((cell) => cell.trim())
            .filter(Boolean);
        if (overflow.length > 0)
            raw[IMPORT_OVERFLOW_KEY] = overflow.join(' | ');

        for (const value of Object.values(raw)) {
            if (value.length > IMPORT_LIMITS.maxCellLength) {
                throw new CsvFileError(
                    `Row ${info.lines} has a value longer than ${IMPORT_LIMITS.maxCellLength} characters. Is a quote missing?`,
                );
            }
        }
        return { rowNumber: info.lines, raw };
    });

    return { headers, rows };
}
