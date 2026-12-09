import type { z } from 'zod';
import type { createLeadSourceSchema } from '../lead-sources.schemas.js';

export type CreateLeadSourceInput = z.output<typeof createLeadSourceSchema>;

export interface LeadSourceRecord {
    id: number;
    name: string;
    footerText: string;
    active: boolean;
}
