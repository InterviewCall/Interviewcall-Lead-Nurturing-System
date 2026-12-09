import type { ImportMapping, ImportRawRow } from '@app/contracts';
import { mapRow } from './import-columns.js';
import {
    parseLeadInput,
    type LeadDetails,
    type LeadParseOptions,
} from './lead-input.js';
import type { LeadExtra } from './merge-lead.js';

export type ParsedImportRow =
    | { ok: true; lead: LeadDetails; extra: LeadExtra; warnings: string[] }
    | { ok: false; reason: string };

/** The longest note a row can carry (import_rows.note). */
export const NOTE_MAX = 500;

/** Fits text to a database column, ending with "..." when it had to be cut. */
export function fitNote(text: string): string {
    return text.length <= NOTE_MAX ? text : `${text.slice(0, NOTE_MAX - 3)}...`;
}

/** One CSV row through the mapping and the same lead rules the single-lead form uses. */
export function parseImportRow(
    raw: ImportRawRow,
    mapping: ImportMapping,
    options?: LeadParseOptions,
): ParsedImportRow {
    const mapped = mapRow(raw, mapping);
    if (mapped.overflow) {
        return {
            ok: false,
            reason: 'The row has more cells than the header has columns. Check for a comma inside a value that is not in quotes',
        };
    }
    const result = parseLeadInput(mapped.input, options);
    if (!result.ok) {
        return {
            ok: false,
            reason: fitNote(
                result.issues.map((issue) => issue.message).join('; '),
            ),
        };
    }
    return {
        ok: true,
        lead: result.lead,
        extra: mapped.extra,
        warnings: result.warnings,
    };
}
