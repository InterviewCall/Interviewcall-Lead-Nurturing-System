import {
    MESSAGE_REF_PATTERN,
    SES_MESSAGE_TAG,
    type DeliveryEventType,
} from '@app/contracts';
import { z } from 'zod';

/** What an SES event report says about the message it is for. */
export interface SesEventUpdate {
    /** Our own message reference, from the tag set when the email was sent. */
    ref: string;
    type: DeliveryEventType;
    detail: string | null;
    at: Date;
    /** Bounces only: the address itself is bad, so no more email should go to it. */
    permanent?: boolean;
}

const MAX_DETAIL = 500;

const recipient = z
    .object({
        diagnosticCode: z.string().optional(),
        status: z.string().optional(),
    })
    .loose();
const timed = z.object({ timestamp: z.string().optional() }).loose().optional();

// Only the parts of an SES event we read. Everything else is left alone, so a new field from AWS breaks nothing.
const sesEventSchema = z
    .object({
        eventType: z.string().optional(),
        notificationType: z.string().optional(),
        mail: z
            .object({
                timestamp: z.string().optional(),
                tags: z.record(z.string(), z.array(z.string())).optional(),
            })
            .loose(),
        delivery: timed,
        open: timed,
        click: z
            .object({
                timestamp: z.string().optional(),
                link: z.string().optional(),
            })
            .loose()
            .optional(),
        bounce: z
            .object({
                bounceType: z.string().optional(),
                bounceSubType: z.string().optional(),
                timestamp: z.string().optional(),
                bouncedRecipients: z.array(recipient).optional(),
            })
            .loose()
            .optional(),
        complaint: z
            .object({
                complaintFeedbackType: z.string().optional(),
                timestamp: z.string().optional(),
            })
            .loose()
            .optional(),
        reject: z.object({ reason: z.string().optional() }).loose().optional(),
        failure: z
            .object({ errorMessage: z.string().optional() })
            .loose()
            .optional(),
        deliveryDelay: z
            .object({
                delayType: z.string().optional(),
                timestamp: z.string().optional(),
                delayedRecipients: z.array(recipient).optional(),
            })
            .loose()
            .optional(),
    })
    .loose();

const clip = (text: string) =>
    text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
const join = (head: string, tail: string | undefined) =>
    clip(tail ? `${head}: ${tail}` : head);
const timeOf = (...candidates: (string | undefined)[]): Date => {
    for (const candidate of candidates) {
        const date = candidate ? new Date(candidate) : undefined;
        if (date && !Number.isNaN(date.getTime())) return date;
    }
    return new Date();
};

/**
 * Turns the JSON inside an SNS notification into an update, or null when it isn't about one of our
 * tagged emails or isn't a kind of report we track.
 */
export function interpretSesEvent(rawMessage: string): SesEventUpdate | null {
    let json: unknown;
    try {
        json = JSON.parse(rawMessage);
    } catch {
        return null;
    }
    const parsed = sesEventSchema.safeParse(json);
    if (!parsed.success) return null;
    const event = parsed.data;

    const ref = event.mail.tags?.[SES_MESSAGE_TAG]?.[0];
    if (!ref || !MESSAGE_REF_PATTERN.test(ref)) return null;

    const sentAt = event.mail.timestamp;
    const update = (
        type: DeliveryEventType,
        detail: string | null,
        at: Date,
    ): SesEventUpdate => ({ ref, type, detail, at });

    switch (event.eventType ?? event.notificationType) {
        case 'Send':
            return update('sent', null, timeOf(sentAt));
        case 'Delivery':
            return update(
                'delivered',
                null,
                timeOf(event.delivery?.timestamp, sentAt),
            );
        case 'Bounce': {
            const { bounceType, bounceSubType, bouncedRecipients, timestamp } =
                event.bounce ?? {};
            const first = bouncedRecipients?.[0];
            const head = `${bounceType ?? 'Unknown'} bounce${bounceSubType ? ` (${bounceSubType})` : ''}`;
            return {
                ...update(
                    'bounced',
                    join(head, first?.diagnosticCode ?? first?.status),
                    timeOf(timestamp, sentAt),
                ),
                permanent: bounceType === 'Permanent',
            };
        }
        case 'Complaint': {
            const type = event.complaint?.complaintFeedbackType;
            return update(
                'complained',
                clip(
                    `The recipient reported it as spam${type ? ` (${type})` : ''}`,
                ),
                timeOf(event.complaint?.timestamp, sentAt),
            );
        }
        case 'Reject':
            return update(
                'rejected',
                join('SES rejected it', event.reject?.reason),
                timeOf(sentAt),
            );
        case 'Rendering Failure':
            return update(
                'rendering_failed',
                join('SES could not render it', event.failure?.errorMessage),
                timeOf(sentAt),
            );
        case 'DeliveryDelay': {
            const { delayType, delayedRecipients, timestamp } =
                event.deliveryDelay ?? {};
            const first = delayedRecipients?.[0];
            return update(
                'delayed',
                join(
                    `Delayed (${delayType ?? 'unknown reason'})`,
                    first?.diagnosticCode ?? first?.status,
                ),
                timeOf(timestamp, sentAt),
            );
        }
        // Opens are indicative only: some mail apps load images without anyone reading.
        case 'Open':
            return update(
                'opened',
                null,
                timeOf(event.open?.timestamp, sentAt),
            );
        case 'Click':
            return update(
                'clicked',
                event.click?.link ? clip(event.click.link) : null,
                timeOf(event.click?.timestamp, sentAt),
            );
        default:
            return null;
    }
}
