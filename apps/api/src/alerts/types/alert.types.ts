export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface Alert {
    /** Stable, so the same problem is the same alert from one check to the next. */
    key: string;
    severity: AlertSeverity;
    title: string;
    detail: string;
    count?: number;
    /** Where in the app to look at it. */
    link?: string;
}

/** What the checks look at, gathered in one go so the rules themselves stay plain. */
export interface AlertFacts {
    now: Date;
    workerSeen: boolean;
    /** Messages that should have gone by now, and when the oldest was due. */
    overdue: { count: number; oldestDueAt: Date | null };
    /** Handed to the queue a while ago and still not sent. */
    stuckQueued: number;
    unknown: number;
    /** Real messages in the last hour. */
    lastHour: { sent: number; failed: number };
    failedLastDay: number;
    /** Real emails due in the last 7 days. */
    email: { sent: number; bounced: number; complained: number };
    delivery: {
        /** Whether SES is set up to report back. */
        configured: boolean;
        /** Emails sent between 2 hours and 2 days ago that no report has moved on from "sent". */
        awaitingReport: number;
        /** Emails reported delivered in the last 2 days. */
        deliveredLast2Days: number;
    };
}
