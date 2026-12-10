/**
 * A cell that starts with = + - @ is read by Excel as a formula, and one that came from an upload could
 * do harm when a staff member opens the error file. A leading apostrophe makes Excel show it as text.
 * Phone numbers and plain numbers start with + or - too, and cannot do anything, so they are left alone.
 */
const HARMLESS = /^[+-]?\d[\d\s().-]*$/;

export function csvCell(value: string): string {
    let text = value;
    if (/^[=+\-@\t\r]/.test(text) && !HARMLESS.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV text that Excel opens as UTF-8, with Windows line endings. */
export function toCsv(rows: string[][]): string {
    return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** The rows as CSV lines, without the byte-order mark, so a long file can be written in pieces. */
export function csvLines(rows: string[][]): string {
    return rows.length === 0
        ? ''
        : `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** How a file starts, so Excel reads it as UTF-8. */
export const CSV_BOM = '﻿';

const IST_OFFSET_MS = 330 * 60 * 1000;

/** A moment as Indian time, "2026-12-09 16:11", which is what the staff read. Empty for none. */
export function istStamp(date: Date | null | undefined): string {
    if (!date) return '';
    return new Date(date.getTime() + IST_OFFSET_MS)
        .toISOString()
        .slice(0, 16)
        .replace('T', ' ');
}
