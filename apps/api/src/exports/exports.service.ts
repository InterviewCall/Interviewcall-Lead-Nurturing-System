import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Channel, MessageStatus, Prisma, StopReason } from '@app/prisma';
import { AuditService } from '../audit/audit.service.js';
import { auditWhere } from '../audit/audit-log.repository.js';
import type { AuditFilter } from '../audit/types/audit.types.js';
import { istStamp } from '../common/csv/write-csv.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import { leadWhere } from '../leads/lead.repository.js';
import type { LeadRunStatus } from '../leads/types/lead.types.js';
import { messageWhere } from '../messages/message.repository.js';
import type { MessageFilter } from '../messages/types/message.types.js';
import { suppressionWhere } from '../compliance/suppression.repository.js';
import type { ListSuppressionsQuery } from '../compliance/types/compliance.types.js';
import { ReportsService } from '../reports/reports.service.js';
import {
    assertExportSize,
    EXPORT_CHUNK,
    type CsvExport,
} from './csv-export.js';

export const STATUS_LABEL: Record<MessageStatus, string> = {
    SCHEDULED: 'Scheduled',
    QUEUED: 'Queued',
    SENDING: 'Sending',
    SENT: 'Sent',
    DELIVERED: 'Delivered',
    FAILED: 'Failed',
    BOUNCED: 'Bounced',
    COMPLAINED: 'Marked as spam',
    UNKNOWN: 'Unclear: may have been sent',
    CANCELLED: 'Cancelled',
};

export const STOP_LABEL: Record<StopReason, string> = {
    VSL_REGISTERED: 'Registered on the VSL',
    UNSUBSCRIBED: 'Unsubscribed',
    COMPLAINED: 'Marked the mail as spam',
    STAFF_STOPPED: 'Stopped by a person',
    RUN_CANCELLED: 'The run was cancelled',
};

/** Reads a table a page at a time by id, so a big file never sits in memory. */
async function* byId<T extends { id: number }>(
    read: (afterId: number, take: number) => Promise<T[]>,
): AsyncGenerator<T[]> {
    let after = 0;
    for (;;) {
        const rows = await read(after, EXPORT_CHUNK);
        if (rows.length === 0) return;
        yield rows;
        after = rows[rows.length - 1]!.id;
        if (rows.length < EXPORT_CHUNK) return;
    }
}

const messageSelect = {
    id: true,
    channel: true,
    day: true,
    status: true,
    dueAt: true,
    sentAt: true,
    deliveredAt: true,
    openedAt: true,
    clickedAt: true,
    lastError: true,
    template: { select: { key: true } },
    run: { select: { name: true, dryRun: true } },
    enrollment: {
        select: {
            status: true,
            stopReason: true,
            lead: { select: { fullName: true, email: true, phone: true } },
        },
    },
} satisfies Prisma.MessageSelect;

const MESSAGE_HEADER = [
    'Run',
    'Lead',
    'Email',
    'Phone',
    'Day',
    'Channel',
    'Template',
    'Status',
    'Due (IST)',
    'Sent (IST)',
    'Delivered (IST)',
    'Opened or read (IST)',
    'Clicked (IST)',
    'Error',
    'Lead status',
    'Stopped because',
];

type MessageRecord = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;

const messageRow = (m: MessageRecord): string[] => [
    m.run.dryRun ? `${m.run.name} (dry run)` : m.run.name,
    m.enrollment.lead.fullName,
    m.enrollment.lead.email,
    m.enrollment.lead.phone ?? '',
    String(m.day),
    m.channel === Channel.EMAIL ? 'Email' : 'WhatsApp',
    m.template.key,
    STATUS_LABEL[m.status],
    istStamp(m.dueAt),
    istStamp(m.sentAt),
    istStamp(m.deliveredAt),
    istStamp(m.openedAt),
    istStamp(m.clickedAt),
    m.lastError ?? '',
    m.enrollment.status === 'ACTIVE'
        ? 'Active'
        : m.enrollment.status === 'COMPLETED'
          ? 'Finished'
          : 'Stopped',
    m.enrollment.stopReason ? STOP_LABEL[m.enrollment.stopReason] : '',
];

/** The files staff download. Each is the same selection as the list on screen, written out in full. */
@Injectable()
export class ExportsService {
    constructor(
        private readonly db: DatabaseService,
        private readonly audit: AuditService,
        private readonly reports: ReportsService,
    ) {}

    private async messageFile(
        name: string,
        where: Prisma.MessageWhereInput,
        filter: CsvExport['filter'],
    ): Promise<CsvExport> {
        const count = await this.db.message.count({ where });
        assertExportSize(count);
        return {
            name,
            header: MESSAGE_HEADER,
            count,
            filter,
            chunks: (async function* (db: DatabaseService) {
                for await (const rows of byId((afterId, take) =>
                    db.message.findMany({
                        where: { AND: [where, { id: { gt: afterId } }] },
                        select: messageSelect,
                        orderBy: { id: 'asc' },
                        take,
                    }),
                ))
                    yield rows.map(messageRow);
            })(this.db),
        };
    }

    /** Every message of a run: what was planned, what happened, and to whom. */
    async run(runId: number): Promise<CsvExport> {
        const run = await this.db.run.findUnique({
            where: { id: runId },
            select: { id: true },
        });
        if (!run) throw new NotFoundException(`There is no run ${runId}`);
        return this.messageFile(`run-${runId}`, { runId }, { runId });
    }

    /** The failures list, whichever status it is showing. */
    messages(filter: MessageFilter): Promise<CsvExport> {
        return this.messageFile(
            `messages-${filter.status.toLowerCase()}`,
            messageWhere(filter),
            {
                status: filter.status,
                channel: filter.channel ?? null,
                runId: filter.runId ?? null,
                reason: filter.reason ?? null,
                q: filter.q ?? null,
            },
        );
    }

    async leads(filter: {
        q?: string | undefined;
        sourceId?: number | undefined;
        runStatus?: LeadRunStatus | undefined;
    }): Promise<CsvExport> {
        const where = leadWhere(filter);
        const count = await this.db.lead.count({ where });
        assertExportSize(count);
        return {
            name: 'leads',
            header: [
                'Name',
                'Email',
                'Phone',
                'Company',
                'CTC',
                'Graduation year',
                'Domain',
                'Source',
                'Added (IST)',
                'In a run now',
            ],
            count,
            filter: {
                q: filter.q ?? null,
                sourceId: filter.sourceId ?? null,
                runStatus: filter.runStatus ?? null,
            },
            chunks: (async function* (db: DatabaseService) {
                for await (const rows of byId((afterId, take) =>
                    db.lead.findMany({
                        where: { AND: [where, { id: { gt: afterId } }] },
                        select: {
                            id: true,
                            fullName: true,
                            email: true,
                            phone: true,
                            company: true,
                            ctc: true,
                            graduationYear: true,
                            domain: true,
                            createdAt: true,
                            source: { select: { name: true } },
                            enrollments: {
                                where: { status: 'ACTIVE' },
                                select: { id: true },
                                take: 1,
                            },
                        },
                        orderBy: { id: 'asc' },
                        take,
                    }),
                ))
                    yield rows.map((lead) => [
                        lead.fullName,
                        lead.email,
                        lead.phone ?? '',
                        lead.company ?? '',
                        lead.ctc ?? '',
                        lead.graduationYear ? String(lead.graduationYear) : '',
                        lead.domain ?? '',
                        lead.source.name,
                        istStamp(lead.createdAt),
                        lead.enrollments.length > 0 ? 'Yes' : 'No',
                    ]);
            })(this.db),
        };
    }

    async doNotContact(
        query: Pick<ListSuppressionsQuery, 'reason' | 'channel' | 'q'>,
    ): Promise<CsvExport> {
        const where = suppressionWhere(query);
        const count = await this.db.suppression.count({ where });
        assertExportSize(count);
        const REASON: Record<string, string> = {
            UNSUBSCRIBED: 'Asked us to stop',
            COMPLAINED: 'Marked our mail as spam',
            HARD_BOUNCE: 'Address bounced',
            MANUAL: 'Just this channel',
        };
        return {
            name: 'do-not-contact',
            header: ['Channel', 'Address', 'Reason', 'Note', 'Added by', 'Added (IST)'],
            count,
            filter: {
                reason: query.reason ?? null,
                channel: query.channel ?? null,
                q: query.q ?? null,
            },
            chunks: (async function* (db: DatabaseService) {
                for await (const rows of byId((afterId, take) =>
                    db.suppression.findMany({
                        where: { AND: [where, { id: { gt: afterId } }] },
                        select: {
                            id: true,
                            channel: true,
                            address: true,
                            reason: true,
                            note: true,
                            createdAt: true,
                            createdBy: { select: { fullName: true } },
                        },
                        orderBy: { id: 'asc' },
                        take,
                    }),
                ))
                    yield rows.map((entry) => [
                        entry.channel === Channel.EMAIL ? 'Email' : 'WhatsApp',
                        entry.address,
                        REASON[entry.reason] ?? entry.reason,
                        entry.note ?? '',
                        entry.createdBy?.fullName ?? 'The system',
                        istStamp(entry.createdAt),
                    ]);
            })(this.db),
        };
    }

    async auditLog(filter: AuditFilter): Promise<CsvExport> {
        const where = auditWhere(filter);
        const count = await this.db.auditLog.count({ where });
        assertExportSize(count);
        return {
            name: 'activity',
            header: ['When (IST)', 'Who', 'Email', 'Action', 'Record', 'Record id', 'Details', 'IP'],
            count,
            filter: {
                action: filter.action ?? null,
                entity: filter.entity ?? null,
                userId: filter.userId ?? null,
                q: filter.q ?? null,
                from: filter.from?.toISOString() ?? null,
                to: filter.to?.toISOString() ?? null,
            },
            chunks: (async function* (db: DatabaseService) {
                for await (const rows of byId((afterId, take) =>
                    db.auditLog.findMany({
                        where: { AND: [where, { id: { gt: afterId } }] },
                        select: {
                            id: true,
                            createdAt: true,
                            action: true,
                            entity: true,
                            entityId: true,
                            detail: true,
                            ip: true,
                            user: { select: { fullName: true, email: true } },
                        },
                        orderBy: { id: 'asc' },
                        take,
                    }),
                ))
                    yield rows.map((entry) => [
                        istStamp(entry.createdAt),
                        entry.user?.fullName ?? 'The system',
                        entry.user?.email ?? '',
                        entry.action,
                        entry.entity,
                        entry.entityId ?? '',
                        entry.detail === null ? '' : JSON.stringify(entry.detail),
                        entry.ip ?? '',
                    ]);
            })(this.db),
        };
    }

    /** The day-by-day delivery numbers, a row per day and channel. */
    async delivery(days: number): Promise<CsvExport> {
        const daily = await this.reports.daily(days);
        const rows = daily.flatMap((day) =>
            (['EMAIL', 'WHATSAPP'] as const).map((channel) => {
                const c = day[channel];
                return [
                    day.date,
                    channel === 'EMAIL' ? 'Email' : 'WhatsApp',
                    String(c.sent),
                    String(c.delivered),
                    String(c.opened),
                    String(c.clicked),
                    String(c.bounced),
                    String(c.complained),
                    String(c.failed),
                ];
            }),
        );
        return {
            name: 'delivery',
            header: [
                'Day (IST)',
                'Channel',
                'Sent',
                'Delivered',
                'Opened or read',
                'Clicked',
                'Bounced',
                'Marked as spam',
                'Failed',
            ],
            count: rows.length,
            filter: { days },
            chunks: (async function* () {
                yield rows;
            })(),
        };
    }

    /**
     * Who took what out. Written before the first byte goes, so a download that is cut short, or a server that
     * stops part way, still leaves its trace: the record says what the file was meant to hold.
     */
    async record(
        kind: string,
        file: CsvExport,
        actor: AuthUser,
        ip: string | null,
    ): Promise<void> {
        await this.audit.record({
            userId: actor.id,
            action: `export.${kind}`,
            entity: 'export',
            entityId: null,
            detail: { rows: file.count, filter: file.filter },
            ip,
        });
    }
}
