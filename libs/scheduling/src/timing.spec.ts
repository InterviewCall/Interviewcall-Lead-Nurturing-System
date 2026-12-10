import {
    dayLengthMs,
    earliestNextSend,
    mayDispatchAt,
    runDayZero,
    runDueAt,
} from './timing.js';
import { planLead, type PlanStep } from './plan.js';

const ist = (text: string) => new Date(`${text}+05:30`);

describe('the real calendar', () => {
    it('starts Day 0 at once inside the window and waits for the morning outside it', () => {
        expect(runDayZero(ist('2026-12-09T14:30:00'), null)).toEqual(
            ist('2026-12-09T14:30:00'),
        );
        expect(runDayZero(ist('2026-12-09T22:00:00'), null)).toEqual(
            ist('2026-12-10T09:00:00'),
        );
    });

    it('puts later days at the send hour', () => {
        const zero = ist('2026-12-09T14:30:00');
        expect(runDueAt(zero, 2, null)).toEqual(ist('2026-12-11T09:00:00'));
    });

    it('only sends inside the window', () => {
        expect(mayDispatchAt(ist('2026-12-09T08:00:00'), null)).toBe(false);
        expect(mayDispatchAt(ist('2026-12-09T10:00:00'), null)).toBe(true);
    });

    it('moves a late lead to tomorrow at the earliest', () => {
        expect(earliestNextSend(ist('2026-12-09T16:00:00'), null)).toEqual(
            ist('2026-12-10T09:00:00'),
        );
    });
});

describe('the test clock', () => {
    const start = ist('2026-12-09T23:30:00');

    it('starts Day 0 exactly when asked, whatever the hour', () => {
        expect(runDayZero(start, 5)).toEqual(start);
    });

    it('makes a day as long as asked', () => {
        expect(runDueAt(start, 0, 5)).toEqual(start);
        expect(runDueAt(start, 15, 5)).toEqual(
            new Date(start.getTime() + 75 * 60_000),
        );
        expect(dayLengthMs(5)).toBe(5 * 60_000);
    });

    it('ignores the send window', () => {
        expect(mayDispatchAt(ist('2026-12-09T03:00:00'), 5)).toBe(true);
    });

    it('holds a late lead back by one test day', () => {
        expect(earliestNextSend(start, 5)).toEqual(
            new Date(start.getTime() + 5 * 60_000),
        );
    });

    it('refuses a negative day', () => {
        expect(() => runDueAt(start, -1, 5)).toThrow(/0 or more/);
    });
});

describe('what one lead gets', () => {
    const steps: PlanStep[] = [
        { day: 0, channel: 'EMAIL', templateId: 1 },
        { day: 0, channel: 'WHATSAPP', templateId: 2 },
        { day: 2, channel: 'EMAIL', templateId: 3 },
        { day: 5, channel: 'WHATSAPP', templateId: 4 },
    ];
    const zero = ist('2026-12-09T10:00:00');
    const open = { EMAIL: false, WHATSAPP: false };

    it('gets every step when reachable on both channels', () => {
        const plan = planLead(
            steps,
            { hasPhone: true, blocked: open },
            zero,
            null,
        );
        expect(plan.messages).toHaveLength(4);
        expect(plan.skipped).toEqual({});
        expect(plan.messages[2]!.dueAt).toEqual(ist('2026-12-11T09:00:00'));
    });

    it('skips WhatsApp days without a phone', () => {
        const plan = planLead(
            steps,
            { hasPhone: false, blocked: open },
            zero,
            null,
        );
        expect(plan.messages.map((m) => m.channel)).toEqual(['EMAIL', 'EMAIL']);
        expect(plan.skipped).toEqual({ WHATSAPP: 'NO_PHONE' });
    });

    it('skips a blocked channel and keeps the other', () => {
        const plan = planLead(
            steps,
            { hasPhone: true, blocked: { EMAIL: true, WHATSAPP: false } },
            zero,
            null,
        );
        expect(plan.messages.map((m) => m.channel)).toEqual([
            'WHATSAPP',
            'WHATSAPP',
        ]);
        expect(plan.skipped).toEqual({ EMAIL: 'DO_NOT_CONTACT' });
    });

    it('has nothing to send when both channels are blocked', () => {
        const plan = planLead(
            steps,
            { hasPhone: true, blocked: { EMAIL: true, WHATSAPP: true } },
            zero,
            null,
        );
        expect(plan.messages).toEqual([]);
    });
});
