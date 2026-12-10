import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    Prisma,
} from '@app/prisma';
import { atIstHour, DAY_MS, istDayNumber } from '@app/scheduling';
import { DeliveryService, windowStart } from '../delivery/delivery.service.js';
import type {
    DailyRow,
    DayCounts,
    ReportSummary,
    RunReportRow,
} from './types/report.types.js';

const emptyDay = (): DayCounts => ({
    sent: 0,
    delivered: 0,
    opened: 0,
    clicked: 0,
    bounced: 0,
    complained: 0,
    failed: 0,
});

/** What a message's status adds to the counts. The same rules as the dashboard's. */
function addStatus(into: DayCounts, status: MessageStatus, n: number): void {
    switch (status) {
        case MessageStatus.SENT:
            into.sent += n;
            break;
        case MessageStatus.DELIVERED:
            into.sent += n;
            into.delivered += n;
            break;
        case MessageStatus.BOUNCED:
            into.sent += n;
            into.bounced += n;
            break;
        case MessageStatus.COMPLAINED:
            into.sent += n;
            into.complained += n;
            break;
        case MessageStatus.FAILED:
            into.failed += n;
            break;
        default:
            break;
    }
}

const REPORT_RUNS = 25;

interface DailyQueryRow {
    on_day: string;
    channel: Channel;
    status: MessageStatus;
    n: bigint;
    opened: bigint;
    clicked: bigint;
}

/** Numbers for the reports page and the files behind it. */
@Injectable()
export class ReportsService {
    constructor(
        private readonly db: DatabaseService,
        private readonly delivery: DeliveryService,
    ) {}

    async summary(days: number, now = new Date()): Promise<ReportSummary> {
        const since = windowStart(days, now);
        const [totals, daily, runs, stops, suppressions] = await Promise.all([
            this.delivery.summary(days, now),
            this.daily(days, now),
            this.runRows(since),
            this.db.enrollment.groupBy({
                by: ['stopReason'],
                where: {
                    status: EnrollmentStatus.STOPPED,
                    stopReason: { not: null },
                    stoppedAt: { gte: since },
                    run: { dryRun: false },
                },
                _count: { _all: true },
            }),
            this.db.suppression.groupBy({
                by: ['reason'],
                where: { createdAt: { gte: since } },
                _count: { _all: true },
            }),
        ]);
        return {
            days,
            since,
            channels: totals.channels,
            daily,
            runs,
            stops: stops
                .flatMap((row) =>
                    row.stopReason
                        ? [{ reason: row.stopReason, count: row._count._all }]
                        : [],
                )
                .sort((a, b) => b.count - a.count),
            suppressions: suppressions
                .map((row) => ({ reason: row.reason, count: row._count._all }))
                .sort((a, b) => b.count - a.count),
        };
    }

    /** One row per India calendar day, every day in the window, with what each channel did. */
    async daily(days: number, now = new Date()): Promise<DailyRow[]> {
        const firstDay = istDayNumber(now) - (days - 1);
        const since = atIstHour(firstDay, 0);
        const until = atIstHour(istDayNumber(now) + 1, 0);
        const rows = await this.db.$queryRaw<DailyQueryRow[]>(Prisma.sql`
            SELECT DATE_FORMAT(DATE_ADD(m.due_at, INTERVAL 330 MINUTE), '%Y-%m-%d') AS on_day,
                   m.channel AS channel,
                   m.status AS status,
                   COUNT(*) AS n,
                   CAST(SUM(m.opened_at IS NOT NULL) AS UNSIGNED) AS opened,
                   CAST(SUM(m.clicked_at IS NOT NULL) AS UNSIGNED) AS clicked
            FROM messages m
            JOIN runs r ON r.id = m.run_id
            WHERE r.dry_run = 0
              AND m.due_at >= ${since}
              AND m.due_at < ${until}
              AND m.status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED')
            GROUP BY on_day, m.channel, m.status
        `);

        const byDate = new Map<string, DailyRow>();
        const out: DailyRow[] = [];
        for (let day = firstDay; day <= istDayNumber(now); day++) {
            const row: DailyRow = {
                date: new Date(day * DAY_MS).toISOString().slice(0, 10),
                EMAIL: emptyDay(),
                WHATSAPP: emptyDay(),
            };
            byDate.set(row.date, row);
            out.push(row);
        }
        for (const row of rows) {
            const into = byDate.get(row.on_day)?.[row.channel];
            if (!into) continue;
            addStatus(into, row.status, Number(row.n));
            into.opened += Number(row.opened);
            into.clicked += Number(row.clicked);
        }
        return out;
    }

    /** The most recent runs that had messages due in the window, with how each did. */
    private async runRows(since: Date): Promise<RunReportRow[]> {
        const where: Prisma.MessageWhereInput = {
            run: { dryRun: false },
            dueAt: { gte: since },
            status: {
                in: [
                    MessageStatus.SENT,
                    MessageStatus.DELIVERED,
                    MessageStatus.BOUNCED,
                    MessageStatus.COMPLAINED,
                    MessageStatus.FAILED,
                ],
            },
        };
        const ids = (
            await this.db.message.findMany({
                where,
                distinct: ['runId'],
                select: { runId: true },
                orderBy: { runId: 'desc' },
                take: REPORT_RUNS,
            })
        ).map((row) => row.runId);
        if (ids.length === 0) return [];

        const scoped: Prisma.MessageWhereInput = { ...where, runId: { in: ids } };
        const [runs, leads, byStatus, opened, clicked] = await Promise.all([
            this.db.run.findMany({
                where: { id: { in: ids } },
                select: { id: true, name: true, status: true },
            }),
            this.db.enrollment.groupBy({
                by: ['runId'],
                where: { runId: { in: ids } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['runId', 'status'],
                where: scoped,
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['runId'],
                where: { ...scoped, openedAt: { not: null } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['runId'],
                where: { ...scoped, clickedAt: { not: null } },
                _count: { _all: true },
            }),
        ]);

        const rows = new Map<number, RunReportRow>(
            runs.map((run) => [
                run.id,
                {
                    id: run.id,
                    name: run.name,
                    status: run.status,
                    leads: 0,
                    ...emptyDay(),
                },
            ]),
        );
        for (const row of leads) {
            const into = rows.get(row.runId);
            if (into) into.leads = row._count._all;
        }
        for (const row of byStatus) {
            const into = rows.get(row.runId);
            if (into) addStatus(into, row.status, row._count._all);
        }
        for (const row of opened) {
            const into = rows.get(row.runId);
            if (into) into.opened = row._count._all;
        }
        for (const row of clicked) {
            const into = rows.get(row.runId);
            if (into) into.clicked = row._count._all;
        }
        return ids.flatMap((id) => rows.get(id) ?? []);
    }
}
