import { Channel, SuppressionReason } from '@app/prisma';
import { z } from 'zod';
import { auditFilterShape } from '../audit/audit-logs.schemas.js';
import { leadFilterShape } from '../leads/leads.schemas.js';
import { LISTED_STATUSES } from '../messages/types/message.types.js';

export const exportMessagesQuerySchema = z
    .object({
        status: z.enum(LISTED_STATUSES).default('FAILED'),
        channel: z.enum(Channel).optional(),
        runId: z.coerce.number().int().positive().optional(),
        reason: z.string().trim().min(1).max(500).optional(),
        q: z.string().trim().max(100).optional(),
    })
    .strict();

export const exportLeadsQuerySchema = z.object(leadFilterShape).strict();

export const exportSuppressionsQuerySchema = z
    .object({
        q: z.string().trim().max(100).optional(),
        reason: z.enum(SuppressionReason).optional(),
        channel: z.enum(Channel).optional(),
    })
    .strict();

export const exportAuditQuerySchema = z.object(auditFilterShape).strict();

export const exportDeliveryQuerySchema = z
    .object({ days: z.coerce.number().int().min(1).max(90).default(30) })
    .strict();
