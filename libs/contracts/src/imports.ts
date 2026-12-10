/** The lead fields a CSV column can fill. fullName, email and phone are required. */
export const LEAD_FIELDS = [
    'fullName',
    'email',
    'phone',
    'company',
    'ctc',
    'graduationYear',
    'domain',
] as const;
export type LeadField = (typeof LEAD_FIELDS)[number];

export const REQUIRED_LEAD_FIELDS = ['fullName', 'email', 'phone'] as const;

/** What a column becomes: a lead field, an entry in the lead's `extra` details, or nothing. */
export const IMPORT_TARGETS = [...LEAD_FIELDS, 'extra', 'ignore'] as const;
export type ImportTarget = (typeof IMPORT_TARGETS)[number];

/**
 * One CSV column and where it goes. A list, not an object, because MySQL stores JSON objects with their
 * keys re-sorted and the error file must keep the columns in the order the person's file had them.
 */
export type ImportColumn = {
    header: string;
    target: ImportTarget;
};
export type ImportMapping = ImportColumn[];

/** What the API accepts. Rows beyond these limits are refused at upload, so nothing is half-imported. */
export const IMPORT_LIMITS = {
    maxBytes: 5 * 1024 * 1024,
    maxRows: 10_000,
    maxColumns: 50,
    maxHeaderLength: 100,
    maxCellLength: 1_000,
} as const;

/**
 * Where a row's cells beyond the last header are kept. A row with these is rejected: it almost always
 * means an unquoted comma shifted every column after it.
 */
export const IMPORT_OVERFLOW_KEY = '#overflow';

/** A row exactly as the file had it: header -> cell. */
export type ImportRawRow = Record<string, string>;

/** The counts shown after checking a file, and again, as applied, after confirming it. */
export type ImportSummary = {
    total: number;
    new: number;
    update: number;
    duplicate: number;
    inActiveRun: number;
    rejected: number;
    /** Rows imported without a usable phone number. A phone is required now, so new files always report 0; the count stays for older imports. */
    withoutPhone: number;
    /** Imported, but their email is on the do-not-contact list. */
    emailBlocked: number;
    /** Imported, but their phone is on the do-not-contact list. */
    whatsappBlocked: number;
};

export interface ValidateImportJob {
    batchId: number;
}

export interface ConfirmImportJob {
    batchId: number;
    /** The staff member who confirmed, for the audit trail. */
    confirmedById: number;
}
