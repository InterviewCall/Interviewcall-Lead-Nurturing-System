import type { Alert, AlertFacts, AlertSeverity } from './types/alert.types.js';

/** A message due this long ago and still waiting counts as late. */
export const LATE_AFTER_MINUTES = 15;
const VERY_LATE_MINUTES = 60;
/** Failures in the last hour that make a share worth raising. */
export const SPIKE_MIN_FAILED = 10;
const SPIKE_SHARE = 0.2;
const SPIKE_CRITICAL_SHARE = 0.5;
/** Too few emails make a rate meaningless: one bounce in ten is not a trend. */
export const RATE_MIN_SENT = 100;
/** Amazon asks senders to stay under these and may pause an account that does not. */
export const BOUNCE_WARN = 0.05;
export const BOUNCE_CRITICAL = 0.1;
export const COMPLAINT_WARN = 0.001;
export const COMPLAINT_CRITICAL = 0.005;
export const AWAITING_REPORT_MIN = 20;

export const ALERT_KEYS = [
    'worker_silent',
    'messages_late',
    'messages_stuck',
    'outcome_unclear',
    'failure_spike',
    'failures_recent',
    'bounce_rate',
    'complaint_rate',
    'delivery_reports_missing',
    'delivery_tracking_off',
] as const;

const pct = (share: number, digits = 1): string =>
    `${(share * 100).toFixed(digits)}%`;
const plural = (n: number, one: string, many: string): string =>
    `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const ORDER: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };

/** Turns what was found into what staff are told. No database, no clock: the facts carry both. */
export function buildAlerts(f: AlertFacts): Alert[] {
    const alerts: Alert[] = [];

    if (!f.workerSeen)
        alerts.push({
            key: 'worker_silent',
            severity: 'critical',
            title: 'Sending has stopped',
            detail: 'The worker has not reported in for 3 minutes, so nothing is being sent. Check that the worker container is running.',
        });

    if (f.overdue.count > 0) {
        const minutes = f.overdue.oldestDueAt
            ? Math.floor((f.now.getTime() - f.overdue.oldestDueAt.getTime()) / 60_000)
            : 0;
        alerts.push({
            key: 'messages_late',
            severity: minutes >= VERY_LATE_MINUTES ? 'critical' : 'warning',
            title: 'Messages are going out late',
            detail: `${plural(f.overdue.count, 'message was', 'messages were')} due more than ${LATE_AFTER_MINUTES} minutes ago and ${f.overdue.count === 1 ? 'has' : 'have'} not gone yet. The oldest was due ${minutes} minutes ago.`,
            count: f.overdue.count,
            link: '/runs',
        });
    }

    if (f.stuckQueued > 0)
        alerts.push({
            key: 'messages_stuck',
            severity: 'warning',
            title: 'Messages are stuck in the queue',
            detail: `${plural(f.stuckQueued, 'message has', 'messages have')} been waiting for the email or WhatsApp provider for over ${LATE_AFTER_MINUTES} minutes.`,
            count: f.stuckQueued,
            link: '/runs',
        });

    if (f.unknown > 0)
        alerts.push({
            key: 'outcome_unclear',
            severity: 'warning',
            title: 'Some messages may or may not have been sent',
            detail: `${plural(f.unknown, 'message', 'messages')} stopped part way, so it is not known whether the person got ${f.unknown === 1 ? 'it' : 'them'}. They are never sent again unless a person says so.`,
            count: f.unknown,
            link: '/failures?status=UNKNOWN',
        });

    const attempted = f.lastHour.sent + f.lastHour.failed;
    const failShare = attempted === 0 ? 0 : f.lastHour.failed / attempted;
    const spike =
        f.lastHour.failed >= SPIKE_MIN_FAILED && failShare >= SPIKE_SHARE;
    if (spike)
        alerts.push({
            key: 'failure_spike',
            severity: failShare >= SPIKE_CRITICAL_SHARE ? 'critical' : 'warning',
            title: 'Many messages are failing',
            detail: `${plural(f.lastHour.failed, 'message', 'messages')} failed in the last hour, ${pct(failShare, 0)} of what was tried. Look at the reasons on the failures page.`,
            count: f.lastHour.failed,
            link: '/failures',
        });
    else if (f.failedLastDay > 0)
        alerts.push({
            key: 'failures_recent',
            severity: 'info',
            title: 'Some messages failed',
            detail: `${plural(f.failedLastDay, 'message', 'messages')} failed in the last 24 hours. They can be sent again from the failures page.`,
            count: f.failedLastDay,
            link: '/failures',
        });

    if (f.email.sent >= RATE_MIN_SENT) {
        const bounce = f.email.bounced / f.email.sent;
        if (bounce >= BOUNCE_WARN)
            alerts.push({
                key: 'bounce_rate',
                severity: bounce >= BOUNCE_CRITICAL ? 'critical' : 'warning',
                title: 'Too many emails are bouncing',
                detail: `${pct(bounce)} of the emails sent in the last 7 days bounced. Amazon may pause the account above ${pct(BOUNCE_CRITICAL, 0)}. Check where the leads came from.`,
                count: f.email.bounced,
                link: '/failures?status=BOUNCED',
            });
        const complaint = f.email.complained / f.email.sent;
        if (complaint >= COMPLAINT_WARN)
            alerts.push({
                key: 'complaint_rate',
                severity: complaint >= COMPLAINT_CRITICAL ? 'critical' : 'warning',
                title: 'People are marking the emails as spam',
                detail: `${pct(complaint, 2)} of the emails sent in the last 7 days were marked as spam. Amazon may pause the account above ${pct(COMPLAINT_CRITICAL, 1)}.`,
                count: f.email.complained,
                link: '/failures?status=COMPLAINED',
            });
    }

    if (
        f.delivery.configured &&
        f.delivery.awaitingReport >= AWAITING_REPORT_MIN &&
        f.delivery.deliveredLast2Days === 0
    )
        alerts.push({
            key: 'delivery_reports_missing',
            severity: 'warning',
            title: 'Delivery reports are not arriving',
            detail: `${plural(f.delivery.awaitingReport, 'email', 'emails')} went out over 2 hours ago and none has been reported delivered. Check the SES event destination and the SNS subscription.`,
            count: f.delivery.awaitingReport,
        });
    else if (!f.delivery.configured && f.email.sent > 0)
        alerts.push({
            key: 'delivery_tracking_off',
            severity: 'info',
            title: 'Delivery tracking is not set up',
            detail: 'Emails are sent, but SES is not reporting back, so nothing shows as delivered, opened or bounced. Set MAIL_EVENTS_TOPIC_ARN and connect SES to it.',
        });

    return alerts.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}
