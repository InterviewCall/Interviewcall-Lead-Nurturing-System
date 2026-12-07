// India has no daylight saving, so IST is a fixed +05:30 and plain arithmetic is enough.
const IST_OFFSET_MS = 330 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** Number of the IST calendar day `date` falls on, counted from 1 January 1970. */
export const istDayNumber = (date: Date): number =>
    Math.floor((date.getTime() + IST_OFFSET_MS) / DAY_MS);

/** The hour of the day in India, 0 to 23. */
export const istHour = (date: Date): number =>
    new Date(date.getTime() + IST_OFFSET_MS).getUTCHours();

/** The instant that is `hour`:00 IST on IST day number `day`. */
export const atIstHour = (day: number, hour: number): Date =>
    new Date(day * DAY_MS + hour * HOUR_MS - IST_OFFSET_MS);
