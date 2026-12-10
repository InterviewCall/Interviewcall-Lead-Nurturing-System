import { Injectable } from '@nestjs/common';
import { blockedChannels, type SuppressionEntry } from '@app/common';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    Prisma,
    RunStatus,
} from '@app/prisma';
import {
    RETRYABLE_STATUSES,
    type FailureReason,
    type ListMessagesQuery,
    type MessageFilter,
    type MessageRow,
    type RetryResult,
} from './types/message.types.js';

/** How the reasons list names messages that have no error text, and what picks them again. */
export const NO_REASON = '(no reason recorded)';

const rowSelect = {
    id: true,
    status: true,
    channel: true,
    day: true,
    lastError: true,
    attempts: true,
    dueAt: true,
    sentAt: true,
    updatedAt: true,
    template: { select: { key: true } },
    run: { select: { id: true, name: true, dryRun: true } },
    enrollment: {
        select: {
            id: true,
            status: true,
            stopReason: true,
            lead: {
                select: { id: true, fullName: true, email: true, phone: true },
            },
        },
    },
} satisfies Prisma.MessageSelect;

type Row = Prisma.MessageGetPayload<{ select: typeof rowSelect }>;

const toRow = (row: Row): MessageRow => ({
    id: row.id,
    status: row.status,
    channel: row.channel,
    day: row.day,
    templateKey: row.template.key,
    lastError: row.lastError,
    attempts: row.attempts,
    dueAt: row.dueAt,
    sentAt: row.sentAt,
    updatedAt: row.updatedAt,
    lead: row.enrollment.lead,
    run: row.run,
    enrollment: {
        id: row.enrollment.id,
        status: row.enrollment.status,
        stopReason: row.enrollment.stopReason,
    },
});

/** The filter as a database condition. Shared with the exports, so a list and its CSV always agree. */
export function messageWhere(filter: MessageFilter): Prisma.MessageWhereInput {
    return {
        status: filter.status,
        ...(filter.channel && { channel: filter.channel }),
        ...(filter.runId && { runId: filter.runId }),
        ...(filter.reason && {
            lastError: filter.reason === NO_REASON ? null : filter.reason,
        }),
        ...(filter.q && {
            OR: [
                { lastError: { contains: filter.q } },
                { enrollment: { lead: { fullName: { contains: filter.q } } } },
                { enrollment: { lead: { email: { contains: filter.q } } } },
                { enrollment: { lead: { phone: { contains: filter.q } } } },
            ],
        }),
    };
}

export const MESSAGE_ROW_SELECT = rowSelect;
export { toRow as toMessageRow };

const CHUNK = 500;

@Injectable()
export class MessageRepository {
    constructor(private readonly db: DatabaseService) {}

    async page(
        query: ListMessagesQuery,
    ): Promise<{ items: MessageRow[]; total: number }> {
        const where = messageWhere(query);
        const [rows, total] = await this.db.$transaction([
            this.db.message.findMany({
                where,
                select: rowSelect,
                // The most recent trouble first.
                orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
                skip: (query.page - 1) * query.pageSize,
                take: query.pageSize,
            }),
            this.db.message.count({ where }),
        ]);
        return { items: rows.map(toRow), total };
    }

    /** The error texts behind the messages, most common first, so the list can be narrowed to one cause. */
    async reasons(
        filter: Pick<MessageFilter, 'status' | 'channel' | 'runId'>,
    ): Promise<FailureReason[]> {
        const rows = await this.db.message.groupBy({
            by: ['lastError'],
            where: messageWhere(filter),
            _count: { _all: true },
            orderBy: { _count: { lastError: 'desc' } },
            take: 25,
        });
        return rows.map((row) => ({
            reason: row.lastError ?? NO_REASON,
            count: row._count._all,
        }));
    }

    async idsMatching(filter: MessageFilter, limit: number): Promise<number[]> {
        const rows = await this.db.message.findMany({
            where: messageWhere(filter),
            select: { id: true },
            orderBy: { id: 'asc' },
            take: limit,
        });
        return rows.map((row) => row.id);
    }

    /**
     * Puts messages back to be sent. What cannot be sent again is left alone, with the reason counted: a lead
     * who was stopped, a run that was cancelled, an address now on the do-not-contact list, a message whose
     * outcome is unclear when the person has not confirmed it.
     *
     * A message that failed on a lead's last day leaves a finished lead and a finished run. Those are opened
     * again so the dispatcher picks the message up, unless the lead has meanwhile joined another run of the
     * same sequence.
     */
    async retry(
        ids: number[],
        options: { confirmUnknown: boolean; byName: string },
        now: Date,
    ): Promise<RetryResult> {
        const skipped = new Map<string, number>();
        const skip = (reason: string, n = 1) =>
            skipped.set(reason, (skipped.get(reason) ?? 0) + n);
        let retried = 0;

        for (let start = 0; start < ids.length; start += CHUNK) {
            const chunk = ids.slice(start, start + CHUNK);
            const found = await this.db.message.findMany({
                where: { id: { in: chunk } },
                select: {
                    id: true,
                    status: true,
                    channel: true,
                    run: { select: { id: true, status: true, dryRun: true } },
                    enrollment: {
                        select: {
                            id: true,
                            status: true,
                            leadId: true,
                            sequence: { select: { key: true } },
                            lead: { select: { email: true, phone: true } },
                        },
                    },
                },
            });
            if (found.length < chunk.length)
                skip('Not found', chunk.length - found.length);

            const entries = await this.suppressionsFor(
                found.map((m) => m.enrollment.lead),
            );

            type Candidate = (typeof found)[number];
            const eligible: Candidate[] = [];
            for (const message of found) {
                const { enrollment, run } = message;
                if (!RETRYABLE_STATUSES.includes(message.status))
                    skip('Nothing to retry: it is not failed');
                else if (
                    message.status === MessageStatus.UNKNOWN &&
                    !options.confirmUnknown
                )
                    skip('May already have been sent: confirm to send again');
                else if (run.dryRun) skip('It was a dry run');
                else if (run.status === RunStatus.CANCELLED)
                    skip('The run was cancelled');
                else if (enrollment.status === EnrollmentStatus.STOPPED)
                    skip('The lead was stopped');
                else if (
                    blockedChannels(entries(enrollment.lead))[message.channel]
                )
                    skip('On the do-not-contact list');
                else eligible.push(message);
            }
            if (eligible.length === 0) continue;

            const result = await this.db.$transaction(
                async (tx) => {
                    // A lead can be in one run of a sequence at a time, enforced by the active key.
                    const reopening = new Map<
                        number,
                        { key: string; leadId: number }
                    >();
                    for (const m of eligible)
                        if (m.enrollment.status === EnrollmentStatus.COMPLETED)
                            reopening.set(m.enrollment.id, {
                                key: `${m.enrollment.sequence.key}:${m.enrollment.leadId}`,
                                leadId: m.enrollment.leadId,
                            });
                    const taken = new Set<number>();
                    if (reopening.size > 0) {
                        const busy = await tx.enrollment.findMany({
                            where: {
                                activeKey: {
                                    in: [...reopening.values()].map(
                                        (r) => r.key,
                                    ),
                                },
                            },
                            select: { activeKey: true },
                        });
                        const busyKeys = new Set(busy.map((b) => b.activeKey));
                        for (const [id, r] of reopening)
                            if (busyKeys.has(r.key)) taken.add(id);
                    }

                    const go = eligible.filter(
                        (m) => !taken.has(m.enrollment.id),
                    );
                    const blockedByOtherRun = eligible.length - go.length;
                    if (go.length === 0)
                        return { done: 0, raced: 0, blockedByOtherRun };

                    const { count } = await tx.message.updateMany({
                        where: {
                            id: { in: go.map((m) => m.id) },
                            status: { in: [...RETRYABLE_STATUSES] },
                        },
                        data: {
                            status: MessageStatus.SCHEDULED,
                            dueAt: now,
                            attempts: 0,
                            lastError: null,
                            queuedAt: null,
                        },
                    });

                    for (const [id, r] of reopening)
                        if (!taken.has(id))
                            await tx.enrollment.updateMany({
                                where: {
                                    id,
                                    status: EnrollmentStatus.COMPLETED,
                                },
                                data: {
                                    status: EnrollmentStatus.ACTIVE,
                                    activeKey: r.key,
                                },
                            });
                    const runs = [
                        ...new Set(
                            go
                                .filter((m) => m.run.status === RunStatus.COMPLETED)
                                .map((m) => m.run.id),
                        ),
                    ];
                    if (runs.length > 0)
                        await tx.run.updateMany({
                            where: {
                                id: { in: runs },
                                status: RunStatus.COMPLETED,
                            },
                            data: {
                                status: RunStatus.RUNNING,
                                completedAt: null,
                            },
                        });

                    await tx.messageEvent.createMany({
                        data: go.map((m) => ({
                            messageId: m.id,
                            type: 'retry',
                            detail: `Sent again by ${options.byName}`,
                            providerEventId: `retry-${m.id}-${now.getTime()}`,
                            occurredAt: now,
                        })),
                        skipDuplicates: true,
                    });
                    return {
                        done: count,
                        raced: go.length - count,
                        blockedByOtherRun,
                    };
                },
                { timeout: 60_000, maxWait: 10_000 },
            );
            retried += result.done;
            if (result.raced > 0)
                skip('It changed while being retried', result.raced);
            if (result.blockedByOtherRun > 0)
                skip(
                    'The lead is now in another run of this sequence',
                    result.blockedByOtherRun,
                );
        }

        return {
            retried,
            skipped: [...skipped.entries()]
                .map(([reason, count]) => ({ reason, count }))
                .sort((a, b) => b.count - a.count),
        };
    }

    /** A lookup from a lead's email and phone to every do-not-contact entry that applies to them. */
    private async suppressionsFor(
        leads: { email: string; phone: string | null }[],
    ): Promise<(lead: { email: string; phone: string | null }) => SuppressionEntry[]> {
        const emails = [...new Set(leads.map((l) => l.email))];
        const phones = [
            ...new Set(leads.flatMap((l) => (l.phone ? [l.phone] : []))),
        ];
        const rows =
            emails.length + phones.length === 0
                ? []
                : await this.db.suppression.findMany({
                      where: {
                          OR: [
                              { channel: Channel.EMAIL, address: { in: emails } },
                              ...(phones.length > 0
                                  ? [
                                        {
                                            channel: Channel.WHATSAPP,
                                            address: { in: phones },
                                        },
                                    ]
                                  : []),
                          ],
                      },
                      select: { channel: true, address: true, reason: true },
                  });
        return (lead) =>
            rows.filter(
                (row) =>
                    (row.channel === Channel.EMAIL &&
                        row.address === lead.email) ||
                    (row.channel === Channel.WHATSAPP &&
                        row.address === lead.phone),
            );
    }
}
