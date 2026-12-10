import { UnprocessableEntityException } from '@nestjs/common';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import {
    assertExportSize,
    exportFileName,
    MAX_EXPORT_ROWS,
    streamCsv,
} from './csv-export.js';

function fakeResponse() {
    const chunks: string[] = [];
    const headers: Record<string, string> = {};
    const res = {
        destroyed: false,
        writableEnded: false,
        status: vi.fn().mockReturnThis(),
        set: vi.fn((h: Record<string, string>) => {
            Object.assign(headers, h);
            return res;
        }),
        write: vi.fn((text: string, cb: (e?: Error) => void) => {
            chunks.push(text);
            cb();
            return true;
        }),
        end: vi.fn(() => {
            res.writableEnded = true;
        }),
        destroy: vi.fn(() => {
            res.destroyed = true;
        }),
    };
    return { res: res as unknown as Response & typeof res, chunks, headers };
}

async function* pieces(...rows: string[][][]) {
    for (const piece of rows) yield piece;
}

describe('exportFileName', () => {
    it('names the file after what it holds and the day', () => {
        expect(exportFileName('leads', new Date('2026-12-09T10:00:00Z'))).toBe(
            'leads-2026-12-09.csv',
        );
    });
});

describe('assertExportSize', () => {
    it('accepts the limit and refuses more, telling the person what to do', () => {
        expect(() => assertExportSize(MAX_EXPORT_ROWS)).not.toThrow();
        expect(() => assertExportSize(MAX_EXPORT_ROWS + 1)).toThrow(
            UnprocessableEntityException,
        );
        expect(() => assertExportSize(MAX_EXPORT_ROWS + 1)).toThrow(
            /Narrow the filter/,
        );
    });
});

describe('streamCsv', () => {
    it('writes the header with a byte-order mark, then every piece, and ends', async () => {
        const { res, chunks, headers } = fakeResponse();
        const written = await streamCsv(res, {
            name: 'leads',
            header: ['Name', 'Email'],
            count: 3,
            filter: {},
            chunks: pieces([['A', 'a@x.com'], ['B', 'b@x.com']], [['C', 'c@x.com']]),
        });
        expect(written).toBe(3);
        expect(chunks.join('')).toBe(
            '﻿Name,Email\r\nA,a@x.com\r\nB,b@x.com\r\nC,c@x.com\r\n',
        );
        expect(res.end).toHaveBeenCalledOnce();
        expect(headers['Content-Type']).toBe('text/csv; charset=utf-8');
        expect(headers['Content-Disposition']).toMatch(
            /^attachment; filename="leads-\d{4}-\d{2}-\d{2}\.csv"$/,
        );
        expect(headers['Cache-Control']).toBe('no-store');
    });

    it('defuses cells a spreadsheet would run as a formula', async () => {
        const { res, chunks } = fakeResponse();
        await streamCsv(res, {
            name: 'x',
            header: ['Name'],
            count: 1,
            filter: {},
            chunks: pieces([['=HYPERLINK("http://evil")']]),
        });
        expect(chunks.join('')).toContain(`"'=HYPERLINK(""http://evil"")"`);
    });

    it('stops quietly when the download is closed part way', async () => {
        const { res } = fakeResponse();
        let first = true;
        res.write = vi.fn((text: string, cb: (e?: Error) => void) => {
            if (first) first = false;
            else res.destroyed = true;
            cb();
            return true;
        }) as never;
        const written = await streamCsv(res, {
            name: 'x',
            header: ['A'],
            count: 2,
            filter: {},
            chunks: pieces([['1']], [['2']]),
        });
        expect(written).toBe(1);
        expect(res.destroy).toHaveBeenCalled();
        expect(res.end).not.toHaveBeenCalled();
    });
});
