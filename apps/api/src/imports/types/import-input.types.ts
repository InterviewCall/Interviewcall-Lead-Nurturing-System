import type { z } from 'zod';
import type {
    listImportRowsQuerySchema,
    listImportsQuerySchema,
    uploadImportSchema,
    validateImportSchema,
} from '../imports.schemas.js';

export type UploadImportInput = z.output<typeof uploadImportSchema>;
export type ValidateImportInput = z.output<typeof validateImportSchema>;
export type ListImportsQuery = z.output<typeof listImportsQuerySchema>;
export type ListImportRowsQuery = z.output<typeof listImportRowsQuerySchema>;
