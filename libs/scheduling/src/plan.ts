import { runDueAt, type DayMinutes } from './timing.js';
import type { SendWindow } from './schedule.js';
import { DEFAULT_SEND_WINDOW } from './schedule.js';

export type PlanChannel = 'EMAIL' | 'WHATSAPP';

export interface PlanStep {
    day: number;
    channel: PlanChannel;
    templateId: number;
}

export interface PlannedMessage extends PlanStep {
    dueAt: Date;
}

/** What decides which of a lead's channels are scheduled. */
export interface PlanLead {
    hasPhone: boolean;
    blocked: Record<PlanChannel, boolean>;
}

/** Why a channel is left out of a lead's schedule. */
export type SkipReason = 'NO_PHONE' | 'DO_NOT_CONTACT';

export interface LeadPlan {
    messages: PlannedMessage[];
    /** Channels that are not scheduled, and why. */
    skipped: Partial<Record<PlanChannel, SkipReason>>;
}

/**
 * The messages one lead will get: every step of the sequence, on the channels the lead can be reached on.
 * No phone means no WhatsApp days; an address on the do-not-contact list loses its channel.
 */
export function planLead(
    steps: readonly PlanStep[],
    lead: PlanLead,
    dayZero: Date,
    dayMinutes: DayMinutes,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): LeadPlan {
    const skipped: LeadPlan['skipped'] = {};
    if (lead.blocked.EMAIL) skipped.EMAIL = 'DO_NOT_CONTACT';
    if (lead.blocked.WHATSAPP) skipped.WHATSAPP = 'DO_NOT_CONTACT';
    else if (!lead.hasPhone) skipped.WHATSAPP = 'NO_PHONE';

    const messages = steps
        .filter((step) => !skipped[step.channel])
        .map((step) => ({
            ...step,
            dueAt: runDueAt(dayZero, step.day, dayMinutes, window),
        }));
    return { messages, skipped };
}
