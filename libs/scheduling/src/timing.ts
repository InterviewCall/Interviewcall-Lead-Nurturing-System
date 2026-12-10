import { DAY_MS } from './ist.js';
import {
    DEFAULT_SEND_WINDOW,
    dayZeroAt,
    dueAtForDay,
    isWithinSendWindow,
    nextDaySendSlot,
    type SendWindow,
} from './schedule.js';

/**
 * How a run keeps time. `null` is the real calendar: IST days, and sending only inside the send window.
 * A number is the test clock: one sequence day lasts that many minutes, and the send window does not apply,
 * so a whole D0 to D15 run can be watched in a short while at any hour.
 */
export type DayMinutes = number | null;

/** A test day shorter than this would send faster than the dispatcher looks. */
export const MIN_TEST_DAY_MINUTES = 1;
/** Longer than this is not a test any more. */
export const MAX_TEST_DAY_MINUTES = 24 * 60;

const MINUTE_MS = 60_000;

/** When Day 0 is due for a run started at `startAt`. */
export function runDayZero(
    startAt: Date,
    dayMinutes: DayMinutes,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    return dayMinutes === null ? dayZeroAt(startAt, window) : startAt;
}

/** When day `day` of a run whose Day 0 is `dayZero` is due. */
export function runDueAt(
    dayZero: Date,
    day: number,
    dayMinutes: DayMinutes,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    if (dayMinutes === null) return dueAtForDay(dayZero, day, window);
    if (!Number.isInteger(day) || day < 0)
        throw new Error(`Sequence day must be 0 or more, got: ${day}`);
    return new Date(dayZero.getTime() + day * dayMinutes * MINUTE_MS);
}

/** Whether a run kept by this clock may send at `now`. */
export function mayDispatchAt(
    now: Date,
    dayMinutes: DayMinutes,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): boolean {
    return dayMinutes !== null || isWithinSendWindow(now, window);
}

/**
 * The catch-up rule: after a day is sent at `sentAt`, the lead's next day waits at least one day (tomorrow's
 * send hour on the real calendar, one test day later on the test clock).
 */
export function earliestNextSend(
    sentAt: Date,
    dayMinutes: DayMinutes,
    window: SendWindow = DEFAULT_SEND_WINDOW,
): Date {
    return dayMinutes === null
        ? nextDaySendSlot(sentAt, window)
        : new Date(sentAt.getTime() + dayMinutes * MINUTE_MS);
}

/** Length of one sequence day, for display and for checking a clock is sane. */
export const dayLengthMs = (dayMinutes: DayMinutes): number =>
    dayMinutes === null ? DAY_MS : dayMinutes * MINUTE_MS;
