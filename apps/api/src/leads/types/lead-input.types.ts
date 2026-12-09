import type { z } from 'zod';
import type {
    createLeadSchema,
    listLeadsQuerySchema,
} from '../leads.schemas.js';

export type CreateLeadInput = z.output<typeof createLeadSchema>;
export type ListLeadsQuery = z.output<typeof listLeadsQuerySchema>;
