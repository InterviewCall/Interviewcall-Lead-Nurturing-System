import {
    IMPORT_TARGETS,
    type ImportMapping,
    type ImportRawRow,
    type ImportSummary,
} from '@app/contracts';
import { z } from 'zod';

const mappingSchema = z.array(
    z.object({ header: z.string(), target: z.enum(IMPORT_TARGETS) }),
);

const count = z.number().int().min(0);
const summarySchema = z.object({
    total: count,
    new: count,
    update: count,
    duplicate: count,
    inActiveRun: count,
    rejected: count,
    withoutPhone: count,
    emailBlocked: count,
    whatsappBlocked: count,
});

const rawSchema = z.record(z.string(), z.string());

/** The columns of a batch, read back from its JSON column. */
export function readMapping(value: unknown): ImportMapping {
    const parsed = mappingSchema.safeParse(value);
    return parsed.success ? parsed.data : [];
}

/** The counts of a batch, or null while there are none (or the column holds something else). */
export function readSummary(value: unknown): ImportSummary | null {
    const parsed = summarySchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** A row as uploaded, read back from its JSON column. */
export function readRawRow(value: unknown): ImportRawRow {
    const parsed = rawSchema.safeParse(value);
    return parsed.success ? parsed.data : {};
}

export function emptySummary(total: number): ImportSummary {
    return {
        total,
        new: 0,
        update: 0,
        duplicate: 0,
        inActiveRun: 0,
        rejected: 0,
        withoutPhone: 0,
        emailBlocked: 0,
        whatsappBlocked: 0,
    };
}
