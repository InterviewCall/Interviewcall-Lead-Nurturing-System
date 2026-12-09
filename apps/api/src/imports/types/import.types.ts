import type {
    ImportMapping,
    ImportRawRow,
    ImportSummary,
    LeadField,
} from '@app/contracts';
import type { ImportRowOutcome, ImportStatus } from '@app/prisma';

export interface ImportRecord {
    id: number;
    fileName: string;
    status: ImportStatus;
    source: { id: number; name: string };
    uploadedBy: { id: number; fullName: string };
    rowCount: number;
    mapping: ImportMapping;
    summary: ImportSummary | null;
    error: string | null;
    createdAt: Date;
    confirmedAt: Date | null;
}

export interface ImportRowRecord {
    rowNumber: number;
    outcome: ImportRowOutcome;
    note: string | null;
    raw: ImportRawRow;
    leadId: number | null;
}

export interface PreviewRow {
    rowNumber: number;
    raw: ImportRawRow;
}

export interface NewImport {
    fileName: string;
    sourceId: number;
    uploadedById: number;
    mapping: ImportMapping;
    rows: PreviewRow[];
}

export interface ImportRowFilter {
    outcome?: ImportRowOutcome;
    withNotes?: boolean;
}

/** The public shape of an import in API responses. */
export interface ImportResponse extends Omit<ImportRecord, 'uploadedBy'> {
    uploadedBy: { id: number; fullName: string };
    missingRequired: LeadField[];
    preview?: PreviewRow[];
}

/** A file as multer hands it over: kept in memory, never written to disk. */
export interface UploadedCsv {
    originalname: string;
    mimetype: string;
    size: number;
    buffer: Buffer;
}
