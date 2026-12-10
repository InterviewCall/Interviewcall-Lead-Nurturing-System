import type { z } from 'zod';
import type {
    createLeadSourceSchema,
    updateLeadSourceSchema,
} from '../lead-sources.schemas.js';

export type CreateLeadSourceInput = z.output<typeof createLeadSourceSchema>;
export type UpdateLeadSourceInput = z.output<typeof updateLeadSourceSchema>;

export interface LeadSourceRecord {
    id: number;
    name: string;
    footerText: string;
    active: boolean;
}
