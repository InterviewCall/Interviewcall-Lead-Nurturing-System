import { atIstHour, istDayNumber, istHour } from './ist.js';

export interface SendWindow {
    /** First hour (IST) in which messages may go out. */
    startHour: number;
    /** Sending stops when this hour begins: 19 means the last send is at 18:59. */
    endHour: number;
    /** When Day 1 onward becomes due, IST. */
    sendHour: number;
}

/** The rules WorkR uses today. */
export const DEFAULT_SEND_WINDOW: SendWindow = {
    startHour: 9,
    endHour: 19,
    sendHour: 9,
};

export function assertSendWindow({
    startHour,
    endHour,
    sendHour,
}: SendWindow): void {
    const hour = (value: number) =>
        Number.isInteger(value) && value >= 0 && value <= 24;
    if (
        ![startHour, endHour, sendHour].every(hour) ||
        startHour >= endHour ||
        sendHour < startHour ||
        sendHour >= endHour
    ) {
        throw new Error(
            `Invalid send window: start ${startHour}, end ${endHour}, send ${sendHour}`,
        );
    }
}

export function isWithinSendWindow(
    now: Date,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): boolean {
    const hour = istHour(now);
    return hour >= window.startHour && hour < window.endHour;
}

/**
 * When Day 0 of a run started at `startAt` is due: at once inside the window, at opening time if started
 * before it, and the next day if started after it closed.
 */
export function dayZeroAt(
    startAt: Date,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    if (isWithinSendWindow(startAt, window)) return startAt;
    const day = istDayNumber(startAt);
    return atIstHour(
        istHour(startAt) < window.startHour ? day : day + 1,
        window.startHour,
    );
}

/** Day N is due at the send hour, N IST calendar days after the day Day 0 falls on. */
export function dueAtForDay(
    dayZero: Date,
    day: number,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    if (!Number.isInteger(day) || day < 0)
        throw new Error(`Sequence day must be 0 or more, got: ${day}`);
    return day === 0
        ? dayZero
        : atIstHour(istDayNumber(dayZero) + day, window.sendHour);
}

/** Every step of a run started at `startAt`, with its due time. */
export function buildSchedule<T extends { day: number }>(
    startAt: Date,
    steps: readonly T[],
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Array<T & { dueAt: Date }> {
    const dayZero = dayZeroAt(startAt, window);
    return steps.map((step) => ({
        ...step,
        dueAt: dueAtForDay(dayZero, step.day, window),
    }));
}

/** Tomorrow (IST) at the send hour. */
export function nextDaySendSlot(
    now: Date,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    return atIstHour(istDayNumber(now) + 1, window.sendHour);
}

/**
 * Catch-up rule: a lead who has fallen behind (the worker was down, say) gets at most one sequence day per
 * calendar day. After a day is sent at `sentAt`, the next one waits until at least tomorrow.
 */
export function notBeforeNextDay(
    plannedDueAt: Date,
    sentAt: Date,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    const earliest = nextDaySendSlot(sentAt, window);
    return plannedDueAt > earliest ? plannedDueAt : earliest;
}
