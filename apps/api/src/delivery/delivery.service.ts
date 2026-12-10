import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Channel, MessageStatus, type Prisma } from '@app/prisma';
import { atIstHour, istDayNumber } from '@app/scheduling';

export interface DeliveryCounts {
    sent: number;
    delivered: number;
    opened: number;
    clicked: number;
    bounced: number;
    complained: number;
    failed: number;
    unknown: number;
    waiting: number;
}

export interface DeliverySummary {
    days: number | null;
    since: Date | null;
    channels: Record<Channel, DeliveryCounts>;
}

const empty = (): DeliveryCounts => ({
    sent: 0,
    delivered: 0,
    opened: 0,
    clicked: 0,
    bounced: 0,
    complained: 0,
    failed: 0,
    unknown: 0,
    waiting: 0,
});

/** The start of the window: midnight in India, so "7 days" is today and the six days before it. */
export const windowStart = (days: number, now: Date): Date =>
    atIstHour(istDayNumber(now) - (days - 1), 0);

/** How what was sent is doing, for the dashboard. */
@Injectable()
export class DeliveryService {
    constructor(private readonly db: DatabaseService) {}

    /**
     * Counts the messages of real runs (a dry run sends nothing) that were due in the window (whole days in India, today included), by what became of
     * them. Cancelled ones are left out: they were never going to be sent.
     */
    async summary(
        days: number | undefined,
        now = new Date(),
    ): Promise<DeliverySummary> {
        const since = days === undefined ? null : windowStart(days, now);
        const where: Prisma.MessageWhereInput = {
            run: { dryRun: false },
            ...(since && { dueAt: { gte: since } }),
        };
        const [byStatus, opened, clicked] = await Promise.all([
            this.db.message.groupBy({
                by: ['channel', 'status'],
                where,
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['channel'],
                where: { ...where, openedAt: { not: null } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['channel'],
                where: { ...where, clickedAt: { not: null } },
                _count: { _all: true },
            }),
        ]);

        const channels: Record<Channel, DeliveryCounts> = {
            EMAIL: empty(),
            WHATSAPP: empty(),
        };
        for (const row of byStatus) {
            const into = channels[row.channel];
            const n = row._count._all;
            switch (row.status) {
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
                case MessageStatus.UNKNOWN:
                    into.unknown += n;
                    break;
                case MessageStatus.SCHEDULED:
                case MessageStatus.QUEUED:
                case MessageStatus.SENDING:
                    into.waiting += n;
                    break;
                case MessageStatus.CANCELLED:
                    break;
            }
        }
        for (const row of opened) channels[row.channel].opened = row._count._all;
        for (const row of clicked)
            channels[row.channel].clicked = row._count._all;
        return { days: days ?? null, since, channels };
    }
}
