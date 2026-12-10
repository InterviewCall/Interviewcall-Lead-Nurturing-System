import { UnprocessableEntityException } from '@nestjs/common';
import type { Response } from 'express';
import { CSV_BOM, csvLines } from '../common/csv/write-csv.js';

/** The most rows one file holds. Past it the person narrows the filter, so a file never takes the server down. */
export const MAX_EXPORT_ROWS = 200_000;
/** Rows read from the database at a time. */
export const EXPORT_CHUNK = 1_000;

export interface CsvExport {
    /** Used in the file name, "<name>-2026-12-09.csv". */
    name: string;
    header: string[];
    /** How many rows the file will have, counted before anything is written. */
    count: number;
    /** The rows, in pieces. */
    chunks: AsyncIterable<string[][]>;
    /** What is written to the audit log beside the row count. */
    filter: Record<string, string | number | boolean | null>;
}

export const exportFileName = (name: string, now = new Date()): string =>
    `${name}-${now.toISOString().slice(0, 10)}.csv`;

/** Refuses a file that would be too big, before anything is written. */
export function assertExportSize(count: number): void {
    if (count > MAX_EXPORT_ROWS)
        throw new UnprocessableEntityException(
            `That is ${count.toLocaleString('en-US')} rows, more than one file holds (${MAX_EXPORT_ROWS.toLocaleString('en-US')}). Narrow the filter and try again.`,
        );
}

/**
 * Writes the file piece by piece, so memory stays flat however many rows there are. Resolves with the rows
 * written, which is fewer than counted if the person closed the download.
 */
export async function streamCsv(
    res: Response,
    file: CsvExport,
    now = new Date(),
): Promise<number> {
    res.status(200).set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFileName(file.name, now)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Export-Rows': String(file.count),
    });
    let written = 0;
    const write = (text: string): Promise<void> =>
        new Promise((resolve, reject) => {
            if (res.destroyed || res.writableEnded) return reject(new Error('closed'));
            res.write(text, (error) => (error ? reject(error) : resolve()));
        });
    try {
        await write(CSV_BOM + csvLines([file.header]));
        for await (const rows of file.chunks) {
            await write(csvLines(rows));
            written += rows.length;
        }
        res.end();
    } catch {
        // The person closed the download, or the connection broke. There is nobody left to tell.
        res.destroy();
    }
    return written;
}
