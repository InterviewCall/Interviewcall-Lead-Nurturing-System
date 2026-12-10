import { describe, expect, it } from 'vitest';
import { buildAlerts } from './alert-rules.js';
import type { AlertFacts } from './types/alert.types.js';

const NOW = new Date('2026-12-09T10:00:00Z');

const calm = (over: Partial<AlertFacts> = {}): AlertFacts => ({
    now: NOW,
    workerSeen: true,
    overdue: { count: 0, oldestDueAt: null },
    stuckQueued: 0,
    unknown: 0,
    lastHour: { sent: 50, failed: 0 },
    failedLastDay: 0,
    email: { sent: 500, bounced: 5, complained: 0 },
    delivery: { configured: true, awaitingReport: 0, deliveredLast2Days: 400 },
    ...over,
});

const keys = (facts: AlertFacts) => buildAlerts(facts).map((a) => a.key);

describe('buildAlerts', () => {
    it('says nothing when all is well', () => {
        expect(buildAlerts(calm())).toEqual([]);
    });

    it('raises a critical alert when the worker has gone quiet', () => {
        const [alert] = buildAlerts(calm({ workerSeen: false }));
        expect(alert).toMatchObject({ key: 'worker_silent', severity: 'critical' });
    });

    it('warns about late messages, and turns critical after an hour', () => {
        const at = (minutes: number) =>
            buildAlerts(
                calm({
                    overdue: {
                        count: 4,
                        oldestDueAt: new Date(NOW.getTime() - minutes * 60_000),
                    },
                }),
            )[0]!;
        expect(at(20)).toMatchObject({ key: 'messages_late', severity: 'warning', count: 4 });
        expect(at(20).detail).toContain('20 minutes ago');
        expect(at(90).severity).toBe('critical');
    });

    it('reports stuck and unclear messages, singular and plural', () => {
        expect(buildAlerts(calm({ stuckQueued: 1 }))[0]!.detail).toContain('1 message has');
        const unclear = buildAlerts(calm({ unknown: 3 }))[0]!;
        expect(unclear.key).toBe('outcome_unclear');
        expect(unclear.link).toBe('/failures?status=UNKNOWN');
    });

    it('does not call a handful of failures a spike', () => {
        expect(keys(calm({ lastHour: { sent: 5, failed: 4 }, failedLastDay: 4 }))).toEqual(['failures_recent']);
    });

    it('raises a spike when enough fail and they are a fifth of the tries', () => {
        const warning = buildAlerts(calm({ lastHour: { sent: 40, failed: 12 } }))[0]!;
        expect(warning).toMatchObject({ key: 'failure_spike', severity: 'warning' });
        const critical = buildAlerts(calm({ lastHour: { sent: 10, failed: 12 } }))[0]!;
        expect(critical.severity).toBe('critical');
        expect(keys(calm({ lastHour: { sent: 500, failed: 12 } }))).not.toContain('failure_spike');
    });

    it('judges the bounce and complaint rates only with enough emails', () => {
        expect(keys(calm({ email: { sent: 50, bounced: 20, complained: 5 } }))).toEqual([]);
        const warn = buildAlerts(calm({ email: { sent: 1000, bounced: 60, complained: 0 } }))[0]!;
        expect(warn).toMatchObject({ key: 'bounce_rate', severity: 'warning' });
        expect(warn.detail).toContain('6.0%');
        expect(
            buildAlerts(calm({ email: { sent: 1000, bounced: 120, complained: 0 } }))[0]!.severity,
        ).toBe('critical');
        const spam = buildAlerts(calm({ email: { sent: 1000, bounced: 0, complained: 2 } }))[0]!;
        expect(spam).toMatchObject({ key: 'complaint_rate', severity: 'warning' });
        expect(
            buildAlerts(calm({ email: { sent: 1000, bounced: 0, complained: 6 } }))[0]!.severity,
        ).toBe('critical');
    });

    it('notices when delivery reports stop, or were never set up', () => {
        expect(
            keys(calm({ delivery: { configured: true, awaitingReport: 30, deliveredLast2Days: 0 } })),
        ).toEqual(['delivery_reports_missing']);
        expect(
            keys(calm({ delivery: { configured: true, awaitingReport: 30, deliveredLast2Days: 3 } })),
        ).toEqual([]);
        expect(
            keys(calm({ delivery: { configured: false, awaitingReport: 0, deliveredLast2Days: 0 } })),
        ).toEqual(['delivery_tracking_off']);
        expect(
            keys(
                calm({
                    email: { sent: 0, bounced: 0, complained: 0 },
                    delivery: { configured: false, awaitingReport: 0, deliveredLast2Days: 0 },
                }),
            ),
        ).toEqual([]);
    });

    it('lists the worst first', () => {
        const all = buildAlerts(
            calm({
                workerSeen: false,
                unknown: 1,
                failedLastDay: 2,
                delivery: { configured: false, awaitingReport: 0, deliveredLast2Days: 0 },
            }),
        ).map((a) => a.severity);
        expect(all).toEqual(['critical', 'warning', 'info', 'info']);
    });
});
