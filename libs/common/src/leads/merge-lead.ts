import type { LeadDetails } from './lead-input.js';

/** Extra columns kept on a lead: header -> value. */
export type LeadExtra = Record<string, string>;

/** A lead as stored: its details plus what the file had in columns without a field of their own. */
export interface StoredLeadDetails extends LeadDetails {
    extra: LeadExtra | null;
}

export type LeadChanges = Partial<Omit<LeadDetails, 'email'>> & {
    extra?: LeadExtra;
};

const MERGEABLE = [
    'fullName',
    'phone',
    'company',
    'ctc',
    'graduationYear',
    'domain',
] as const;

/** Reads `extra` back from the database, where it is JSON and so could be anything. */
export function asExtra(value: unknown): LeadExtra | null {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const out: LeadExtra = {};
    for (const [key, item] of Object.entries(value))
        if (typeof item === 'string') out[key] = item;
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * What to change on an existing lead so it carries what a new upload says. A value the upload leaves
 * blank never erases one we already have. Returns null when nothing would change.
 */
export function leadChanges(
    existing: StoredLeadDetails,
    incoming: LeadDetails,
    incomingExtra: LeadExtra,
): LeadChanges | null {
    const changes: LeadChanges = {};
    for (const field of MERGEABLE) {
        const value = incoming[field];
        if (value !== null && value !== existing[field])
            Object.assign(changes, { [field]: value });
    }

    if (Object.keys(incomingExtra).length > 0) {
        const merged = { ...existing.extra, ...incomingExtra };
        const same =
            existing.extra !== null &&
            Object.keys(merged).length === Object.keys(existing.extra).length &&
            Object.entries(merged).every(([k, v]) => existing.extra![k] === v);
        if (!same) changes.extra = merged;
    }

    return Object.keys(changes).length > 0 ? changes : null;
}

/**
 * Two rows of one file about the same person become one lead: the first row wins, and the later row
 * only fills what the first left blank.
 */
export function fillBlanks(
    base: { lead: LeadDetails; extra: LeadExtra },
    other: { lead: LeadDetails; extra: LeadExtra },
): { lead: LeadDetails; extra: LeadExtra } {
    const lead: LeadDetails = { ...base.lead };
    for (const field of MERGEABLE) {
        if (lead[field] === null && other.lead[field] !== null)
            Object.assign(lead, { [field]: other.lead[field] });
    }
    return { lead, extra: { ...other.extra, ...base.extra } };
}
