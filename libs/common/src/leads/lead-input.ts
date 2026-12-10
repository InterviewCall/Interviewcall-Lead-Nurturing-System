import type { LeadField } from '@app/contracts';
import { normalizeEmail } from '../contact/email.js';
import { normalizePhone } from '../contact/phone.js';

/** Longest values the database holds (see leads.prisma). */
export const LEAD_LIMITS = {
    fullName: 150,
    company: 150,
    ctc: 50,
    domain: 100,
} as const;

/** One lead's details, cleaned and ready to save. */
export interface LeadDetails {
    fullName: string;
    /** Lower-case. */
    email: string;
    /** E.164. Null only for a lead saved before a phone was required, which is never produced for a new lead. */
    phone: string | null;
    company: string | null;
    ctc: string | null;
    graduationYear: number | null;
    domain: string | null;
}

/** What a form or a CSV row supplies, before cleaning. */
export type LeadInput = Partial<Record<LeadField, unknown>>;

export interface LeadIssue {
    field: LeadField;
    message: string;
}

export type LeadParseResult =
    | { ok: true; lead: LeadDetails; warnings: string[] }
    | { ok: false; issues: LeadIssue[] };

export interface LeadParseOptions {
    defaultCountryCode?: string;
    /**
     * Whether a usable phone number is required (the default). Only an edit of a lead that has no phone yet
     * turns this off, so its other details can still be changed; removing a phone is refused separately.
     */
    requirePhone?: boolean;
}

/** Text as typed: control characters become spaces, runs of spaces become one, ends are trimmed. */
function clean(value: unknown): string {
    if (typeof value === 'number' || typeof value === 'bigint')
        return String(value);
    if (typeof value !== 'string') return '';
    return value
        .replace(/\p{Cc}/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** An optional text field: blank is nothing, and too long is dropped with a warning, never cut short. */
function optionalText(
    value: unknown,
    label: string,
    max: number,
    warnings: string[],
): string | null {
    const text = clean(value);
    if (!text) return null;
    if (text.length > max) {
        warnings.push(
            `${label} is longer than ${max} characters and was left out`,
        );
        return null;
    }
    return text;
}

function graduationYear(value: unknown, warnings: string[]): number | null {
    const text = clean(value);
    if (!text) return null;
    // A spreadsheet may have turned 2024 into "2024.0". The range is the one WorkR accepts at sign-up.
    const match = /^((?:19|20)\d{2})(?:\.0+)?$/.exec(text);
    if (!match) {
        warnings.push(
            'Graduation year is not a year from 1900 to 2099 and was left out',
        );
        return null;
    }
    return Number(match[1]);
}

/**
 * The one set of rules for a lead, used by the single-lead form and by every CSV row.
 * The name, a usable email and a usable mobile number are required, because the sequence needs both channels.
 * Anything else that is wrong is left out with a warning, because a lead is worth more than the one column that failed.
 */
export function parseLeadInput(
    input: LeadInput,
    options: LeadParseOptions = {},
): LeadParseResult {
    const issues: LeadIssue[] = [];
    const warnings: string[] = [];

    const fullName = clean(input.fullName);
    if (!fullName) {
        issues.push({ field: 'fullName', message: 'Name is missing' });
    } else if (fullName.length < 2) {
        issues.push({ field: 'fullName', message: 'Name is too short' });
    } else if (fullName.length > LEAD_LIMITS.fullName) {
        issues.push({
            field: 'fullName',
            message: `Name is longer than ${LEAD_LIMITS.fullName} characters`,
        });
    } else if (!/\p{L}/u.test(fullName)) {
        issues.push({ field: 'fullName', message: 'Name has no letters' });
    }

    const rawEmail = clean(input.email);
    const email = rawEmail ? normalizeEmail(rawEmail) : null;
    if (!rawEmail) {
        issues.push({ field: 'email', message: 'Email is missing' });
    } else if (!email) {
        issues.push({ field: 'email', message: 'Email is not valid' });
    }

    const rawPhone = clean(input.phone);
    let phone: string | null = null;
    if (rawPhone) {
        phone = normalizePhone(rawPhone, options.defaultCountryCode);
    }
    if (options.requirePhone !== false) {
        if (!rawPhone) {
            issues.push({ field: 'phone', message: 'Phone number is missing' });
        } else if (!phone) {
            issues.push({
                field: 'phone',
                message: 'Phone number is not a usable mobile number',
            });
        }
    } else if (rawPhone && !phone) {
        warnings.push(
            'Phone number is not a usable mobile number, so WhatsApp will be skipped',
        );
    }

    if (issues.length > 0 || !email) return { ok: false, issues };

    return {
        ok: true,
        warnings,
        lead: {
            fullName,
            email,
            phone,
            company: optionalText(
                input.company,
                'Company',
                LEAD_LIMITS.company,
                warnings,
            ),
            ctc: optionalText(input.ctc, 'CTC', LEAD_LIMITS.ctc, warnings),
            graduationYear: graduationYear(input.graduationYear, warnings),
            domain: optionalText(
                input.domain,
                'Domain',
                LEAD_LIMITS.domain,
                warnings,
            ),
        },
    };
}
