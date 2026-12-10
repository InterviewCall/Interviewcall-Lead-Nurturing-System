import { Inject, Injectable } from '@nestjs/common';
import { REDIS, REDIS_CONFIG, type RedisConfig } from '@app/common';
import { heartbeatKey } from '@app/contracts';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    RunStatus,
    type Prisma,
} from '@app/prisma';
import { isWithinSendWindow } from '@app/scheduling';
import type { Redis } from 'ioredis';
import { APP_CONFIG } from '../config/app.config.js';
import type { AppConfig } from '../config/types/app-config.types.js';
import { buildAlerts, LATE_AFTER_MINUTES } from './alert-rules.js';
import type { Alert, AlertFacts } from './types/alert.types.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Several people watching the dashboard ask the database once per this long, not once each. */
const CACHE_MS = 10_000;

/** What needs a person's attention right now: looked at the same way by the dashboard and the notifier. */
@Injectable()
export class AlertsService {
    private cached: { at: number; alerts: Alert[] } | undefined;

    constructor(
        private readonly db: DatabaseService,
        @Inject(REDIS) private readonly redis: Redis,
        @Inject(REDIS_CONFIG) private readonly redisConfig: RedisConfig,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    async current(now = new Date()): Promise<Alert[]> {
        if (this.cached && Date.now() - this.cached.at < CACHE_MS)
            return this.cached.alerts;
        const alerts = buildAlerts(await this.facts(now));
        this.cached = { at: Date.now(), alerts };
        return alerts;
    }

    private async facts(now: Date): Promise<AlertFacts> {
        const lateBefore = new Date(now.getTime() - LATE_AFTER_MINUTES * MINUTE);
        const hourAgo = new Date(now.getTime() - HOUR);
        const dayAgo = new Date(now.getTime() - 24 * HOUR);
        const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR);
        const twoHoursAgo = new Date(now.getTime() - 2 * HOUR);
        const twoDaysAgo = new Date(now.getTime() - 48 * HOUR);

        // A run on the calendar sends only inside the send window, so it is late only once the window has been
        // open for a while. A run on the test clock sends at any hour.
        const calendarOpen =
            isWithinSendWindow(now) && isWithinSendWindow(lateBefore);
        const real: Prisma.MessageWhereInput = { run: { dryRun: false } };
        const sentStatuses = [
            MessageStatus.SENT,
            MessageStatus.DELIVERED,
            MessageStatus.BOUNCED,
            MessageStatus.COMPLAINED,
        ];

        const [
            heartbeat,
            overdue,
            stuckQueued,
            unknown,
            sentLastHour,
            failedLastHour,
            failedLastDay,
            emailByStatus,
            awaitingReport,
            deliveredLast2Days,
        ] = await Promise.all([
            this.redis.get(heartbeatKey(this.redisConfig.prefix)),
            this.db.message.aggregate({
                where: {
                    status: MessageStatus.SCHEDULED,
                    dueAt: { lt: lateBefore },
                    enrollment: { status: EnrollmentStatus.ACTIVE },
                    run: {
                        status: RunStatus.RUNNING,
                        ...(calendarOpen ? {} : { dayMinutes: { not: null } }),
                    },
                },
                _count: { _all: true },
                _min: { dueAt: true },
            }),
            this.db.message.count({
                where: { status: MessageStatus.QUEUED, queuedAt: { lt: lateBefore } },
            }),
            this.db.message.count({
                where: { ...real, status: MessageStatus.UNKNOWN },
            }),
            this.db.message.count({
                where: { ...real, status: { in: sentStatuses }, sentAt: { gte: hourAgo } },
            }),
            this.db.message.count({
                where: { ...real, status: MessageStatus.FAILED, updatedAt: { gte: hourAgo } },
            }),
            this.db.message.count({
                where: { ...real, status: MessageStatus.FAILED, updatedAt: { gte: dayAgo } },
            }),
            this.db.message.groupBy({
                by: ['status'],
                where: {
                    ...real,
                    channel: Channel.EMAIL,
                    status: { in: sentStatuses },
                    dueAt: { gte: weekAgo },
                },
                _count: { _all: true },
            }),
            this.db.message.count({
                where: {
                    ...real,
                    channel: Channel.EMAIL,
                    status: MessageStatus.SENT,
                    sentAt: { gte: twoDaysAgo, lt: twoHoursAgo },
                },
            }),
            this.db.message.count({
                where: {
                    ...real,
                    channel: Channel.EMAIL,
                    deliveredAt: { gte: twoDaysAgo },
                },
            }),
        ]);

        const email = { sent: 0, bounced: 0, complained: 0 };
        for (const row of emailByStatus) {
            email.sent += row._count._all;
            if (row.status === MessageStatus.BOUNCED) email.bounced += row._count._all;
            if (row.status === MessageStatus.COMPLAINED)
                email.complained += row._count._all;
        }

        return {
            now,
            workerSeen: heartbeat !== null,
            overdue: { count: overdue._count._all, oldestDueAt: overdue._min.dueAt },
            stuckQueued,
            unknown,
            lastHour: { sent: sentLastHour, failed: failedLastHour },
            failedLastDay,
            email,
            delivery: {
                configured: this.config.webhooks.sesTopicArn !== undefined,
                awaitingReport,
                deliveredLast2Days,
            },
        };
    }
}
