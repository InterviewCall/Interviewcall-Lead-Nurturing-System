import { createHash } from 'node:crypto';
import type { DeliveryEventType, ProviderEventJob } from '@app/contracts';

/**
 * Reads what AiSensy posts about a WhatsApp message. AiSensy's own description of this webhook is not public,
 * so this reads what every WhatsApp provider sends in some form (a message id, a status, a time) and ignores
 * the rest. Whatever it cannot read is dropped rather than guessed at; the first real report shows what to adjust.
 */

const STATUS: Record<string, DeliveryEventType> = {
    sent: 'sent',
    submitted: 'sent',
    accepted: 'sent',
    delivered: 'delivered',
    read: 'opened',
    seen: 'opened',
    failed: 'failed',
    undelivered: 'failed',
    rejected: 'failed',
    error: 'failed',
};

const ID_FIELDS = [
    'submitted_message_id',
    'submittedMessageId',
    'whatsapp_message_id',
    'whatsappMessageId',
    'wamid',
    'message_id',
    'messageId',
    'id',
] as const;
const TIME_FIELDS = [
    'timestamp',
    'statusTimestamp',
    'status_timestamp',
    'updated_at',
    'updatedAt',
    'created_at',
    'createdAt',
] as const;
const REASON_FIELDS = [
    'failed_reason',
    'failedReason',
    'failure_reason',
    'failMessage',
    'reason',
    'error_message',
    'errorMessage',
    'error',
] as const;

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== ''
        ? value.trim()
        : typeof value === 'number' && Number.isFinite(value)
          ? String(value)
          : undefined;

/** Seconds, milliseconds or an ISO string, whichever the provider chose. */
function timeOf(value: unknown): Date | undefined {
    if (typeof value === 'number' || /^\d+$/.test(String(value ?? ''))) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) return undefined;
        const date = new Date(n < 1e11 ? n * 1000 : n);
        return Number.isNaN(date.getTime()) ? undefined : date;
    }
    if (typeof value === 'string') {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? undefined : date;
    }
    return undefined;
}

/** Every object inside the payload, outermost first, with a limit so a hostile payload cannot make this slow. */
function* objects(root: unknown, budget = 200): Generator<Rec> {
    const queue: unknown[] = [root];
    while (queue.length > 0 && budget-- > 0) {
        const next = queue.shift();
        if (Array.isArray(next)) queue.push(...next);
        else if (isRecord(next)) {
            yield next;
            queue.push(...Object.values(next));
        }
    }
}

function reasonOf(record: Rec): string | null {
    for (const field of REASON_FIELDS) {
        const value = record[field];
        const direct = text(value);
        if (direct) return direct.slice(0, 500);
        if (isRecord(value)) {
            const nested = text(value.message) ?? text(value.title);
            if (nested) return nested.slice(0, 500);
        }
    }
    const errors = record.errors;
    if (Array.isArray(errors) && isRecord(errors[0])) {
        const nested = text(errors[0].message) ?? text(errors[0].title);
        if (nested) return nested.slice(0, 500);
    }
    return null;
}

/** The reports in an AiSensy post: none for anything that is not a message status. */
export function readAisensyEvents(body: unknown): ProviderEventJob[] {
    const found = new Map<string, ProviderEventJob>();
    for (const record of objects(body)) {
        const status = text(record.status) ?? text(record.message_status);
        const type = status ? STATUS[status.toLowerCase()] : undefined;
        if (!type) continue;

        const ids = [
            ...new Set(
                ID_FIELDS.map((field) => text(record[field])).filter(
                    (id): id is string => id !== undefined,
                ),
            ),
        ];
        if (ids.length === 0) continue;

        const at =
            TIME_FIELDS.map((field) => timeOf(record[field])).find(Boolean) ??
            new Date();
        const eventId = `aisensy-${createHash('sha1')
            .update(`${ids[0]}|${type}|${at.toISOString()}`)
            .digest('hex')}`;
        found.set(eventId, {
            provider: 'aisensy',
            eventId,
            providerMessageIds: ids,
            type,
            detail: type === 'failed' ? (reasonOf(record) ?? 'Failed') : null,
            at: at.toISOString(),
            payload: record,
        });
    }
    return [...found.values()];
}
