import {
    assertSendWindow,
    buildSchedule,
    DEFAULT_SEND_WINDOW,
    dayZeroAt,
    dueAtForDay,
    isWithinSendWindow,
    notBeforeNextDay,
} from './schedule.js';

/** An IST wall-clock time as a Date. */
const ist = (text: string) => new Date(`${text}+05:30`);
const WORKR_DAYS = [0, 2, 4, 5, 7, 10, 12, 15].map((day) => ({ day }));

describe('send window', () => {
    it.each([
        ['2026-12-05T08:59:59', false],
        ['2026-12-05T09:00:00', true],
        ['2026-12-05T18:59:59', true],
        ['2026-12-05T19:00:00', false],
    ])('%s IST -> %s', (time, inside) => {
        expect(isWithinSendWindow(ist(time))).toBe(inside);
    });

    it('rejects a window that could never send', () => {
        expect(() =>
            assertSendWindow({ startHour: 19, endHour: 9, sendHour: 9 }),
        ).toThrow(/Invalid/);
        expect(() =>
            assertSendWindow({ startHour: 9, endHour: 19, sendHour: 20 }),
        ).toThrow(/Invalid/);
        expect(() => assertSendWindow(DEFAULT_SEND_WINDOW)).not.toThrow();
    });
});

describe('Day 0', () => {
    it('goes at once inside the window', () => {
        const start = ist('2026-12-05T14:30:00');
        expect(dayZeroAt(start)).toEqual(start);
    });

    it('waits for opening time when started early', () => {
        expect(dayZeroAt(ist('2026-12-05T07:15:00'))).toEqual(
            ist('2026-12-05T09:00:00'),
        );
    });

    it('moves to the next day when started after the window closed', () => {
        expect(dayZeroAt(ist('2026-12-05T19:00:00'))).toEqual(
            ist('2026-12-06T09:00:00'),
        );
        expect(dayZeroAt(ist('2026-12-31T23:50:00'))).toEqual(
            ist('2027-01-01T09:00:00'),
        );
    });
});

describe('run schedule', () => {
    const dates = (start: string) =>
        buildSchedule(ist(start), WORKR_DAYS).map((step) =>
            step.dueAt.toISOString().slice(0, 10),
        );

    it('runs a list started on 5 December to 20 December', () => {
        expect(dates('2026-12-05T11:00:00')).toEqual([
            '2026-12-05',
            '2026-12-07',
            '2026-12-09',
            '2026-12-10',
            '2026-12-12',
            '2026-12-15',
            '2026-12-17',
            '2026-12-20',
        ]);
    });

    it('runs a list started a day later one day behind', () => {
        expect(dates('2026-12-06T11:00:00').at(-1)).toBe('2026-12-21');
    });

    it('makes later days due at 09:00 IST whatever time the run started', () => {
        const schedule = buildSchedule(ist('2026-12-05T18:45:00'), WORKR_DAYS);
        expect(schedule[1].dueAt).toEqual(ist('2026-12-07T09:00:00'));
    });

    it('counts from the moved Day 0 when the run started at night', () => {
        const schedule = buildSchedule(ist('2026-12-05T22:00:00'), WORKR_DAYS);
        expect(schedule[0].dueAt).toEqual(ist('2026-12-06T09:00:00'));
        expect(schedule[1].dueAt).toEqual(ist('2026-12-08T09:00:00'));
    });

    it('refuses a negative day', () => {
        expect(() => dueAtForDay(ist('2026-12-05T10:00:00'), -1)).toThrow(
            /0 or more/,
        );
    });
});

describe('catch-up', () => {
    it('keeps the planned time when it is already later than tomorrow', () => {
        const planned = ist('2026-12-12T09:00:00');
        expect(notBeforeNextDay(planned, ist('2026-12-09T11:00:00'))).toEqual(
            planned,
        );
    });

    it('pushes an overdue next day to tomorrow morning', () => {
        expect(
            notBeforeNextDay(
                ist('2026-12-07T09:00:00'),
                ist('2026-12-09T11:00:00'),
            ),
        ).toEqual(ist('2026-12-10T09:00:00'));
    });
});
