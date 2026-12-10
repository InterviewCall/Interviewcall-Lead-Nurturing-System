import type { Channel, StopReason, SuppressionReason } from '@app/prisma';
import type { DeliveryCounts } from '../../delivery/delivery.service.js';

/** What one channel did on one day. */
export interface DayCounts {
    sent: number;
    delivered: number;
    opened: number;
    clicked: number;
    bounced: number;
    complained: number;
    failed: number;
}

export interface DailyRow {
    /** A calendar day in India, YYYY-MM-DD. */
    date: string;
    EMAIL: DayCounts;
    WHATSAPP: DayCounts;
}

export interface RunReportRow extends DayCounts {
    id: number;
    name: string;
    status: string;
    leads: number;
}

export interface ReportSummary {
    days: number;
    since: Date;
    channels: Record<Channel, DeliveryCounts>;
    daily: DailyRow[];
    runs: RunReportRow[];
    stops: { reason: StopReason; count: number }[];
    suppressions: { reason: SuppressionReason; count: number }[];
}
