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
