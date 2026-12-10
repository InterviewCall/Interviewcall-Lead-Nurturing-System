import {
    type Channel,
    EnrollmentStatus,
    MessageStatus,
    type Prisma,
    StopReason,
    SuppressionReason,
} from '@app/prisma';

/**
 * The do-not-contact rules, written once for everything that has to apply them: a person unsubscribing, a
 * staff member adding an entry, and the worker reacting to a bounce or a spam complaint. Each function takes a
 * transaction, so the list and the stopped sequences can never disagree after a crash.
 */

/** What a lead sees in the timeline when a message was cancelled because of the reason. */
const CANCEL_TEXT: Record<SuppressionReason, string> = {
    UNSUBSCRIBED: 'Unsubscribed',
    COMPLAINED: 'Marked as spam',
    HARD_BOUNCE: 'The email address bounced',
    MANUAL: 'On the do-not-contact list',
};

/** Which reason wins when an address is already listed: spam complaints, then unsubscribes, then the rest. */
const STRENGTH: Record<SuppressionReason, number> = {
    MANUAL: 0,
    HARD_BOUNCE: 1,
    UNSUBSCRIBED: 2,
    COMPLAINED: 3,
};

/** Someone who unsubscribes or complains no longer wants anything from us; a bad address or a manual entry is one channel. */
export const blocksEveryChannel = (reason: SuppressionReason): boolean =>
    reason === SuppressionReason.UNSUBSCRIBED ||
    reason === SuppressionReason.COMPLAINED;

const OPEN_MESSAGES = [MessageStatus.SCHEDULED, MessageStatus.QUEUED];

export interface StopResult {
    stopped: number;
    cancelledMessages: number;
}

/**
 * Takes these leads out of every run they are still in and cancels what was not yet sent. A message already
 * handed to a sender is caught by the sender's own last look at the list.
 */
export async function stopEnrollments(
    tx: Prisma.TransactionClient,
    leadIds: number[],
    reason: StopReason,
    cancelText: string,
    now: Date,
): Promise<StopResult> {
    if (leadIds.length === 0) return { stopped: 0, cancelledMessages: 0 };
    const active = await tx.enrollment.findMany({
        where: { leadId: { in: leadIds }, status: EnrollmentStatus.ACTIVE },
        select: { id: true },
    });
    let stopped = 0;
    let cancelledMessages = 0;
    for (const { id } of active) {
        const { count } = await tx.enrollment.updateMany({
            where: { id, status: EnrollmentStatus.ACTIVE },
            data: {
                status: EnrollmentStatus.STOPPED,
                stopReason: reason,
                stoppedAt: now,
                // Frees the lead for a later run of the same sequence.
                activeKey: null,
            },
        });
        if (count === 0) continue;
        stopped += 1;
        const cancelled = await tx.message.updateMany({
            where: { enrollmentId: id, status: { in: OPEN_MESSAGES } },
            data: { status: MessageStatus.CANCELLED, lastError: cancelText },
        });
        cancelledMessages += cancelled.count;
    }
    return { stopped, cancelledMessages };
}

export interface SuppressInput {
    channel: Channel;
    /** A lower-case email address, or an E.164 phone number. */
    address: string;
    reason: SuppressionReason;
    note?: string | null | undefined;
    /** Null for something the system decided: a bounce, a complaint, someone's own unsubscribe. */
    createdById?: number | null | undefined;
    now: Date;
}

export interface SuppressOutcome {
    /** The address was not on the list before. */
    added: boolean;
    /** It was on the list for a weaker reason, and now has this one. */
    upgraded: boolean;
    stoppedEnrollments: number;
    cancelledMessages: number;
}

/**
 * Puts an address on the do-not-contact list and applies it to everyone already in a run.
 *
 * - Unsubscribed or complained: every run the person is in stops, on both channels.
 * - A bounced address or a manual entry: only what is still to go out on that channel is cancelled; the other
 *   channel carries on.
 *
 * Safe to repeat. An address already listed keeps its entry, unless this reason is stronger.
 */
export async function suppressAddress(
    tx: Prisma.TransactionClient,
    input: SuppressInput,
): Promise<SuppressOutcome> {
    const { channel, address, reason, now } = input;

    const { count } = await tx.suppression.createMany({
        data: [
            {
                channel,
                address,
                reason,
                note: input.note ?? null,
                createdById: input.createdById ?? null,
            },
        ],
        skipDuplicates: true,
    });
    let upgraded = false;
    if (count === 0) {
        const existing = await tx.suppression.findUnique({
            where: { channel_address: { channel, address } },
            select: { id: true, reason: true },
        });
        if (existing && STRENGTH[reason] > STRENGTH[existing.reason]) {
            await tx.suppression.update({
                where: { id: existing.id },
                data: { reason },
            });
            upgraded = true;
        }
    }

    // Phone numbers can be shared, so more than one lead may match.
    const leads = await tx.lead.findMany({
        where: channel === 'EMAIL' ? { email: address } : { phone: address },
        select: { id: true },
    });
    const leadIds = leads.map((lead) => lead.id);

    let stoppedEnrollments = 0;
    let cancelledMessages = 0;
    if (blocksEveryChannel(reason)) {
        const result = await stopEnrollments(
            tx,
            leadIds,
            reason === SuppressionReason.COMPLAINED
                ? StopReason.COMPLAINED
                : StopReason.UNSUBSCRIBED,
            CANCEL_TEXT[reason],
            now,
        );
        stoppedEnrollments = result.stopped;
        cancelledMessages = result.cancelledMessages;
    } else if (leadIds.length > 0) {
        const cancelled = await tx.message.updateMany({
            where: {
                channel,
                status: { in: OPEN_MESSAGES },
                enrollment: {
                    leadId: { in: leadIds },
                    status: EnrollmentStatus.ACTIVE,
                },
            },
            data: {
                status: MessageStatus.CANCELLED,
                lastError: CANCEL_TEXT[reason],
            },
        });
        cancelledMessages = cancelled.count;
    }

    return {
        added: count > 0,
        upgraded,
        stoppedEnrollments,
        cancelledMessages,
    };
}
