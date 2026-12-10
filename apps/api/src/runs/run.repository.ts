import { Injectable } from '@nestjs/common';
import type { SuppressionEntry } from '@app/common';
import { TESTING_SEQUENCE_KEY } from '@app/contracts';
import { DatabaseService, stopEnrollments } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    ImportRowOutcome,
    MessageStatus,
    Prisma,
    RunStatus,
    StopReason,
} from '@app/prisma';
import type { PlannedMessage } from '@app/scheduling';
import type {
    ListRunLeadsQuery,
    ListRunsQuery,
    RunDay,
    RunLeadRow,
    RunSummary,
    StatusCounts,
    TimelineEnrollment,
} from './types/run.types.js';

const summarySelect = {
    id: true,
    name: true,
    status: true,
    startAt: true,
    dryRun: true,
    dayMinutes: true,
    importBatchId: true,
    pausedAt: true,
    completedAt: true,
    cancelledAt: true,
    createdAt: true,
    sequence: { select: { id: true, key: true, version: true, name: true } },
    senderProfile: { select: { id: true, name: true } },
    createdBy: { select: { id: true, fullName: true } },
} as const satisfies Prisma.RunSelect;

type SummaryRow = Prisma.RunGetPayload<{ select: typeof summarySelect }>;

export interface SequenceForRun {
    id: number;
    key: string;
    version: number;
    name: string;
    steps: {
        day: number;
        channel: Channel;
        templateId: number;
        templateKey: string;
    }[];
}

export interface LeadForRun {
    id: number;
    email: string;
    phone: string | null;
}

export interface LeadToEnroll {
    leadId: number;
    messages: PlannedMessage[];
}

export interface NewRun {
    name: string;
    sequenceId: number;
    sequenceKey: string;
    senderProfileId: number;
    importBatchId: number | null;
    createdById: number;
    status: RunStatus;
    startAt: Date;
    dryRun: boolean;
    dayMinutes: number | null;
}

/** Thrown when another run took a lead between the check and the save. */
export class LeadAlreadyEnrolledError extends Error {
    constructor() {
        super('A lead was added to another run of this sequence meanwhile');
        this.name = 'LeadAlreadyEnrolledError';
    }
}

const ENROLL_CHUNK = 500;
const MESSAGE_CHUNK = 2_000;
const LOOKUP_CHUNK = 1_000;

const chunks = <T>(items: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size)
        out.push(items.slice(i, i + size));
    return out;
};

const countsByStatus = (
    rows: { status: string; _count: { _all: number } }[],
): StatusCounts => {
    const counts: StatusCounts = {};
    for (const row of rows) counts[row.status] = row._count._all;
    return counts;
};

@Injectable()
export class RunRepository {
    constructor(private readonly db: DatabaseService) {}

    // --- What a run is made of ---

    async findSequence(id: number | undefined): Promise<SequenceForRun | null> {
        const row = await this.db.sequence.findFirst({
            // With no sequence named, the newest real one is used, never the short testing sequence.
            where:
                id === undefined
                    ? { active: true, key: { not: TESTING_SEQUENCE_KEY } }
                    : { id, active: true },
            orderBy: { id: 'desc' },
            select: {
                id: true,
                key: true,
                version: true,
                name: true,
                steps: {
                    orderBy: [{ day: 'asc' }, { channel: 'asc' }],
                    select: {
                        day: true,
                        channel: true,
                        templateId: true,
                        template: { select: { key: true } },
                    },
                },
            },
        });
        if (!row) return null;
        const { steps, ...sequence } = row;
        return {
            ...sequence,
            steps: steps.map((step) => ({
                day: step.day,
                channel: step.channel,
                templateId: step.templateId,
                templateKey: step.template.key,
            })),
        };
    }

    findSenderProfile(
        id: number | undefined,
    ): Promise<{ id: number; name: string } | null> {
        return this.db.senderProfile.findFirst({
            where: id === undefined ? { active: true } : { id, active: true },
            orderBy: { id: 'asc' },
            select: { id: true, name: true },
        });
    }

    findBatch(id: number): Promise<{ id: number; status: string } | null> {
        return this.db.importBatch.findUnique({
            where: { id },
            select: { id: true, status: true },
        });
    }

    /** The people an upload turned into: new, updated and merged rows, once each. */
    async batchLeadIds(batchId: number): Promise<number[]> {
        const rows = await this.db.importRow.findMany({
            where: {
                batchId,
                leadId: { not: null },
                outcome: {
                    in: [
                        ImportRowOutcome.NEW,
                        ImportRowOutcome.UPDATE,
                        ImportRowOutcome.DUPLICATE,
                    ],
                },
            },
            distinct: ['leadId'],
            select: { leadId: true },
        });
        return rows.map((row) => row.leadId!);
    }

    async leadsByIds(ids: number[]): Promise<LeadForRun[]> {
        const found: LeadForRun[] = [];
        for (const part of chunks(ids, LOOKUP_CHUNK)) {
            found.push(
                ...(await this.db.lead.findMany({
                    where: { id: { in: part } },
                    select: { id: true, email: true, phone: true },
                })),
            );
        }
        return found;
    }

    /** Of these leads, the ones already in a run of this sequence that is not over. */
    async leadsInActiveRun(
        sequenceKey: string,
        leadIds: number[],
    ): Promise<Set<number>> {
        const taken = new Set<number>();
        for (const part of chunks(leadIds, LOOKUP_CHUNK)) {
            const rows = await this.db.enrollment.findMany({
                where: {
                    activeKey: {
                        in: part.map((id) => `${sequenceKey}:${id}`),
                    },
                },
                select: { leadId: true },
            });
            for (const row of rows) taken.add(row.leadId);
        }
        return taken;
    }

    /** Do-not-contact entries by address, for the people about to be enrolled. */
    async suppressionsByAddress(
        emails: string[],
        phones: string[],
    ): Promise<{
        email: Map<string, SuppressionEntry[]>;
        phone: Map<string, SuppressionEntry[]>;
    }> {
        const email = new Map<string, SuppressionEntry[]>();
        const phone = new Map<string, SuppressionEntry[]>();
        const add = (
            map: Map<string, SuppressionEntry[]>,
            address: string,
            entry: SuppressionEntry,
        ) => map.set(address, [...(map.get(address) ?? []), entry]);

        for (const part of chunks(emails, LOOKUP_CHUNK)) {
            const rows = await this.db.suppression.findMany({
                where: { channel: Channel.EMAIL, address: { in: part } },
                select: { address: true, channel: true, reason: true },
            });
            for (const row of rows) add(email, row.address, row);
        }
        for (const part of chunks(phones, LOOKUP_CHUNK)) {
            const rows = await this.db.suppression.findMany({
                where: { channel: Channel.WHATSAPP, address: { in: part } },
                select: { address: true, channel: true, reason: true },
            });
            for (const row of rows) add(phone, row.address, row);
        }
        return { email, phone };
    }

    // --- Creating a run ---

    /**
     * Saves the run, its leads and every message they will get, all or nothing. The unique key on an
     * active enrolment is what refuses a lead that another run took in the meantime.
     */
    async createRun(run: NewRun, leads: LeadToEnroll[]): Promise<number> {
        try {
            return await this.db.$transaction(
                async (tx) => {
                    const { sequenceKey, ...data } = run;
                    const created = await tx.run.create({
                        data,
                        select: { id: true },
                    });

                    for (const part of chunks(leads, ENROLL_CHUNK)) {
                        await tx.enrollment.createMany({
                            data: part.map(({ leadId }) => ({
                                runId: created.id,
                                leadId,
                                sequenceId: run.sequenceId,
                                activeKey: `${sequenceKey}:${leadId}`,
                            })),
                        });
                    }

                    const enrollmentIds = new Map<number, number>();
                    const saved = await tx.enrollment.findMany({
                        where: { runId: created.id },
                        select: { id: true, leadId: true },
                    });
                    for (const row of saved)
                        enrollmentIds.set(row.leadId, row.id);

                    const messages = leads.flatMap(({ leadId, messages }) =>
                        messages.map((message) => ({
                            enrollmentId: enrollmentIds.get(leadId)!,
                            runId: created.id,
                            templateId: message.templateId,
                            day: message.day,
                            channel: message.channel,
                            dueAt: message.dueAt,
                        })),
                    );
                    for (const part of chunks(messages, MESSAGE_CHUNK))
                        await tx.message.createMany({ data: part });

                    return created.id;
                },
                { timeout: 120_000, maxWait: 10_000 },
            );
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2002'
            )
                throw new LeadAlreadyEnrolledError();
            throw error;
        }
    }

    // --- Reading runs ---

    async listRuns(
        query: ListRunsQuery,
    ): Promise<{ items: RunSummary[]; total: number }> {
        const where: Prisma.RunWhereInput = query.status
            ? { status: query.status }
            : {};
        const [rows, total] = await Promise.all([
            this.db.run.findMany({
                where,
                orderBy: { id: 'desc' },
                skip: (query.page - 1) * query.pageSize,
                take: query.pageSize,
                select: summarySelect,
            }),
            this.db.run.count({ where }),
        ]);
        return { items: await this.withCounts(rows), total };
    }

    async findRun(id: number): Promise<RunSummary | null> {
        const row = await this.db.run.findUnique({
            where: { id },
            select: summarySelect,
        });
        if (!row) return null;
        return (await this.withCounts([row]))[0]!;
    }

    private async withCounts(rows: SummaryRow[]): Promise<RunSummary[]> {
        if (rows.length === 0) return [];
        const runIds = rows.map((row) => row.id);
        const [enrollments, messages, opened, clicked] = await Promise.all([
            this.db.enrollment.groupBy({
                by: ['runId', 'status'],
                where: { runId: { in: runIds } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['runId', 'status'],
                where: { runId: { in: runIds } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['runId'],
                where: { runId: { in: runIds }, openedAt: { not: null } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['runId'],
                where: { runId: { in: runIds }, clickedAt: { not: null } },
                _count: { _all: true },
            }),
        ]);
        return rows.map((row) => {
            const mine = enrollments.filter((e) => e.runId === row.id);
            const count = (status: EnrollmentStatus) =>
                mine.find((e) => e.status === status)?._count._all ?? 0;
            const active = count(EnrollmentStatus.ACTIVE);
            const completed = count(EnrollmentStatus.COMPLETED);
            const stopped = count(EnrollmentStatus.STOPPED);
            return {
                ...row,
                leads: {
                    total: active + completed + stopped,
                    active,
                    completed,
                    stopped,
                },
                messages: countsByStatus(
                    messages.filter((m) => m.runId === row.id),
                ),
                engagement: {
                    opened:
                        opened.find((o) => o.runId === row.id)?._count._all ??
                        0,
                    clicked:
                        clicked.find((c) => c.runId === row.id)?._count._all ??
                        0,
                },
            };
        });
    }

    /** The day-by-day grid: for each day and channel the sequence has, how its messages stand. */
    async runDays(
        runId: number,
        steps: { day: number; channel: Channel; templateKey: string }[],
    ): Promise<RunDay[]> {
        const [byStatus, opened, byDay] = await Promise.all([
            this.db.message.groupBy({
                by: ['day', 'channel', 'status'],
                where: { runId },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['day', 'channel'],
                where: { runId, openedAt: { not: null } },
                _count: { _all: true },
            }),
            this.db.message.groupBy({
                by: ['day', 'channel'],
                where: { runId },
                _min: { dueAt: true },
                _max: { dueAt: true },
            }),
        ]);
        return steps.map((step) => {
            const times = byDay.find(
                (row) => row.day === step.day && row.channel === step.channel,
            );
            return {
                ...step,
                firstDueAt: times?._min.dueAt ?? null,
                lastDueAt: times?._max.dueAt ?? null,
                counts: countsByStatus(
                    byStatus.filter(
                        (row) =>
                            row.day === step.day &&
                            row.channel === step.channel,
                    ),
                ),
                opened:
                    opened.find(
                        (row) =>
                            row.day === step.day &&
                            row.channel === step.channel,
                    )?._count._all ?? 0,
            };
        });
    }

    async runSequenceSteps(
        sequenceId: number,
    ): Promise<{ day: number; channel: Channel; templateKey: string }[]> {
        const steps = await this.db.sequenceStep.findMany({
            where: { sequenceId },
            orderBy: [{ day: 'asc' }, { channel: 'asc' }],
            select: {
                day: true,
                channel: true,
                template: { select: { key: true } },
            },
        });
        return steps.map((step) => ({
            day: step.day,
            channel: step.channel,
            templateKey: step.template.key,
        }));
    }

    /** The leads of a run, with how far each has got. */
    async listRunLeads(
        runId: number,
        query: ListRunLeadsQuery,
    ): Promise<{ items: RunLeadRow[]; total: number }> {
        const where: Prisma.EnrollmentWhereInput = {
            runId,
            ...(query.status ? { status: query.status } : {}),
            ...(query.q
                ? {
                      lead: {
                          OR: [
                              { fullName: { contains: query.q } },
                              { email: { contains: query.q } },
                              { phone: { contains: query.q } },
                          ],
                      },
                  }
                : {}),
        };
        const [rows, total] = await Promise.all([
            this.db.enrollment.findMany({
                where,
                orderBy: { id: 'asc' },
                skip: (query.page - 1) * query.pageSize,
                take: query.pageSize,
                select: {
                    id: true,
                    status: true,
                    stopReason: true,
                    stoppedAt: true,
                    lead: {
                        select: {
                            id: true,
                            fullName: true,
                            email: true,
                            phone: true,
                        },
                    },
                },
            }),
            this.db.enrollment.count({ where }),
        ]);
        const ids = rows.map((row) => row.id);
        const [statuses, next] = ids.length
            ? await Promise.all([
                  this.db.message.groupBy({
                      by: ['enrollmentId', 'status'],
                      where: { enrollmentId: { in: ids } },
                      _count: { _all: true },
                  }),
                  this.db.message.groupBy({
                      by: ['enrollmentId'],
                      where: {
                          enrollmentId: { in: ids },
                          status: MessageStatus.SCHEDULED,
                      },
                      _min: { dueAt: true },
                  }),
              ])
            : [[], []];
        return {
            total,
            items: rows.map((row) => ({
                enrollmentId: row.id,
                status: row.status,
                stopReason: row.stopReason,
                stoppedAt: row.stoppedAt,
                lead: row.lead,
                messages: countsByStatus(
                    statuses.filter((s) => s.enrollmentId === row.id),
                ),
                nextDueAt:
                    next.find((n) => n.enrollmentId === row.id)?._min.dueAt ??
                    null,
            })),
        };
    }

    /** Everything that was scheduled or sent to one lead, run by run. */
    async leadTimeline(leadId: number): Promise<TimelineEnrollment[]> {
        const rows = await this.db.enrollment.findMany({
            where: { leadId },
            orderBy: { id: 'desc' },
            select: {
                id: true,
                status: true,
                stopReason: true,
                run: {
                    select: {
                        id: true,
                        name: true,
                        status: true,
                        dryRun: true,
                    },
                },
                messages: {
                    orderBy: [{ day: 'asc' }, { channel: 'asc' }],
                    select: {
                        id: true,
                        day: true,
                        channel: true,
                        status: true,
                        dueAt: true,
                        sentAt: true,
                        deliveredAt: true,
                        delayedAt: true,
                        openedAt: true,
                        clickedAt: true,
                        attempts: true,
                        lastError: true,
                        template: { select: { key: true } },
                        events: {
                            orderBy: { occurredAt: 'asc' },
                            take: 10,
                            select: {
                                type: true,
                                detail: true,
                                occurredAt: true,
                            },
                        },
                    },
                },
            },
        });
        return rows.map((row) => ({
            enrollmentId: row.id,
            status: row.status,
            stopReason: row.stopReason,
            run: row.run,
            messages: row.messages.map(({ template, ...message }) => ({
                ...message,
                templateKey: template.key,
            })),
        }));
    }

    leadExists(id: number): Promise<boolean> {
        return this.db.lead
            .count({ where: { id } })
            .then((count) => count === 1);
    }

    // --- Pausing, resuming and ending ---

    /** Only a run that has not finished can be paused. False if it could not be. */
    async pause(id: number, now: Date): Promise<boolean> {
        const { count } = await this.db.run.updateMany({
            where: {
                id,
                status: { in: [RunStatus.SCHEDULED, RunStatus.RUNNING] },
            },
            data: { status: RunStatus.PAUSED, pausedAt: now },
        });
        return count === 1;
    }

    /**
     * Resumes a paused run, moving what is still to send later by as long as it was paused. Messages with the
     * same due time are moved together: a run has few distinct times, however many leads it has.
     * Returns how long it had been paused, or null if the run was not paused.
     */
    async resume(id: number, now: Date): Promise<number | null> {
        return this.db.$transaction(
            async (tx) => {
                const run = await tx.run.findUnique({
                    where: { id },
                    select: { status: true, pausedAt: true, startAt: true },
                });
                if (!run || run.status !== RunStatus.PAUSED || !run.pausedAt)
                    return null;
                const shift = Math.max(
                    0,
                    now.getTime() - run.pausedAt.getTime(),
                );

                const times = await tx.message.findMany({
                    where: { runId: id, status: MessageStatus.SCHEDULED },
                    distinct: ['dueAt'],
                    select: { dueAt: true },
                });
                for (const { dueAt } of times) {
                    await tx.message.updateMany({
                        where: {
                            runId: id,
                            status: MessageStatus.SCHEDULED,
                            dueAt,
                        },
                        data: { dueAt: new Date(dueAt.getTime() + shift) },
                    });
                }

                // A run paused before it began has not started its Day 0 yet, so that moves too.
                const startAt =
                    run.startAt > run.pausedAt
                        ? new Date(run.startAt.getTime() + shift)
                        : run.startAt;
                await tx.run.update({
                    where: { id },
                    data: {
                        startAt,
                        pausedAt: null,
                        status:
                            startAt <= now
                                ? RunStatus.RUNNING
                                : RunStatus.SCHEDULED,
                    },
                });
                return shift;
            },
            { timeout: 60_000, maxWait: 10_000 },
        );
    }

    /**
     * Ends a run that is not over: its leads are stopped and everything not yet sent is cancelled. A message
     * that is being sent at this moment is left alone, and goes out.
     */
    async cancel(
        id: number,
        now: Date,
    ): Promise<{ cancelledMessages: number } | null> {
        return this.db.$transaction(
            async (tx) => {
                const { count } = await tx.run.updateMany({
                    where: {
                        id,
                        status: {
                            in: [
                                RunStatus.SCHEDULED,
                                RunStatus.RUNNING,
                                RunStatus.PAUSED,
                            ],
                        },
                    },
                    data: { status: RunStatus.CANCELLED, cancelledAt: now },
                });
                if (count === 0) return null;
                await tx.enrollment.updateMany({
                    where: { runId: id, status: EnrollmentStatus.ACTIVE },
                    data: {
                        status: EnrollmentStatus.STOPPED,
                        stopReason: StopReason.RUN_CANCELLED,
                        stoppedAt: now,
                        activeKey: null,
                    },
                });
                const cancelled = await tx.message.updateMany({
                    where: {
                        runId: id,
                        status: {
                            in: [MessageStatus.SCHEDULED, MessageStatus.QUEUED],
                        },
                    },
                    data: {
                        status: MessageStatus.CANCELLED,
                        lastError: 'The run was cancelled',
                    },
                });
                return { cancelledMessages: cancelled.count };
            },
            { timeout: 60_000, maxWait: 10_000 },
        );
    }

    /** Takes a lead out of every run they are still in. */
    async stopLead(
        leadId: number,
        now: Date,
    ): Promise<{ stopped: number; cancelledMessages: number }> {
        return this.db.$transaction((tx) =>
            stopEnrollments(
                tx,
                [leadId],
                StopReason.STAFF_STOPPED,
                'Stopped by staff',
                now,
            ),
        );
    }
}
