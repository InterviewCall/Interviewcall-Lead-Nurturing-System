import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { blockedChannels, type SuppressionEntry } from '@app/common';
import { RunStatus } from '@app/prisma';
import {
    DEFAULT_SEND_WINDOW,
    MAX_TEST_DAY_MINUTES,
    MIN_TEST_DAY_MINUTES,
    planLead,
    runDayZero,
    type PlannedMessage,
} from '@app/scheduling';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG } from '../config/app.config.js';
import type { AppConfig } from '../config/types/app-config.types.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import { MAX_RUN_LEADS } from './runs.schemas.js';
import {
    LeadAlreadyEnrolledError,
    RunRepository,
    type LeadToEnroll,
} from './run.repository.js';
import type {
    CreateRunInput,
    ListRunLeadsQuery,
    ListRunsQuery,
    RunDetail,
    RunInput,
    RunLeadRow,
    RunPlanView,
    RunSummary,
    TimelineEnrollment,
} from './types/run.types.js';

/** A run worked out but not saved: what the preview shows, and what create saves. */
interface WorkedOutRun {
    view: RunPlanView;
    sequence: { id: number; key: string };
    senderProfileId: number;
    importBatchId: number | null;
    startAt: Date;
    leads: LeadToEnroll[];
}

export interface RunOptions {
    testClockAllowed: boolean;
    minDayMinutes: number;
    maxDayMinutes: number;
    maxLeads: number;
    sendWindow: {
        startHour: number;
        endHour: number;
        sendHour: number;
        timeZone: string;
    };
}

@Injectable()
export class RunsService {
    constructor(
        private readonly runs: RunRepository,
        private readonly audit: AuditService,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    options(): RunOptions {
        return {
            testClockAllowed: !this.config.isProduction,
            minDayMinutes: MIN_TEST_DAY_MINUTES,
            maxDayMinutes: MAX_TEST_DAY_MINUTES,
            maxLeads: MAX_RUN_LEADS,
            sendWindow: { ...DEFAULT_SEND_WINDOW, timeZone: 'Asia/Kolkata' },
        };
    }

    // --- Starting a run ---

    /** What starting this run would do, without doing it. */
    async preview(input: RunInput, now = new Date()): Promise<RunPlanView> {
        return (await this.workOut(input, now)).view;
    }

    async create(
        input: CreateRunInput,
        actor: AuthUser,
        ip: string | null,
        now = new Date(),
    ): Promise<{ run: RunSummary; plan: RunPlanView }> {
        const planned = await this.workOut(input, now);
        if (planned.leads.length === 0)
            throw new ConflictException(
                `Nobody can be put into this run: ${describeSkipped(planned.view)}`,
            );

        let runId: number;
        try {
            runId = await this.runs.createRun(
                {
                    name: input.name,
                    sequenceId: planned.sequence.id,
                    sequenceKey: planned.sequence.key,
                    senderProfileId: planned.senderProfileId,
                    importBatchId: planned.importBatchId,
                    createdById: actor.id,
                    status:
                        planned.startAt <= now
                            ? RunStatus.RUNNING
                            : RunStatus.SCHEDULED,
                    startAt: planned.startAt,
                    dryRun: input.dryRun,
                    dayMinutes: input.dayMinutes ?? null,
                },
                planned.leads,
            );
        } catch (error) {
            if (error instanceof LeadAlreadyEnrolledError)
                throw new ConflictException(
                    'Some of these leads were just put into another run of this sequence. Check the preview and try again.',
                );
            throw error;
        }

        await this.audit.record({
            userId: actor.id,
            action: 'run.create',
            entity: 'run',
            entityId: runId,
            detail: {
                name: input.name,
                sequence: planned.view.sequence.name,
                leads: planned.leads.length,
                messages: planned.view.messages.total,
                importBatchId: planned.importBatchId,
                dryRun: input.dryRun,
                dayMinutes: input.dayMinutes ?? null,
            },
            ip,
        });
        return { run: (await this.runs.findRun(runId))!, plan: planned.view };
    }

    /** Works out who would be enrolled and what each would get. Nothing is saved. */
    private async workOut(input: RunInput, now: Date): Promise<WorkedOutRun> {
        const dayMinutes = input.dayMinutes ?? null;
        if (dayMinutes !== null && this.config.isProduction)
            throw new BadRequestException(
                'The test clock is not available in production',
            );

        const sequence = await this.runs.findSequence(input.sequenceId);
        if (!sequence)
            throw new NotFoundException(
                input.sequenceId === undefined
                    ? 'There is no active sequence'
                    : 'That sequence does not exist or is not active',
            );
        if (sequence.steps.length === 0)
            throw new ConflictException('That sequence has no steps');
        const profile = await this.runs.findSenderProfile(
            input.senderProfileId,
        );
        if (!profile)
            throw new NotFoundException(
                input.senderProfileId === undefined
                    ? 'There is no active sender profile'
                    : 'That sender profile does not exist or is not active',
            );

        const requestedIds = await this.requestedLeadIds(input);
        const leads = await this.runs.leadsByIds(requestedIds);
        const taken = await this.runs.leadsInActiveRun(
            sequence.key,
            leads.map((lead) => lead.id),
        );
        const open = leads.filter((lead) => !taken.has(lead.id));
        const suppressions = await this.runs.suppressionsByAddress(
            open.map((lead) => lead.email),
            open.flatMap((lead) => (lead.phone ? [lead.phone] : [])),
        );

        const startAt = input.startAt ? new Date(input.startAt) : now;
        const dayZero = runDayZero(startAt < now ? now : startAt, dayMinutes);

        const enroll: LeadToEnroll[] = [];
        const channels = {
            withoutPhone: 0,
            emailBlocked: 0,
            whatsappBlocked: 0,
        };
        let unreachable = 0;
        for (const lead of open) {
            const entries: SuppressionEntry[] = [
                ...(suppressions.email.get(lead.email) ?? []),
                ...(lead.phone
                    ? (suppressions.phone.get(lead.phone) ?? [])
                    : []),
            ];
            const plan = planLead(
                sequence.steps,
                {
                    hasPhone: lead.phone !== null,
                    blocked: blockedChannels(entries),
                },
                dayZero,
                dayMinutes,
            );
            if (plan.messages.length === 0) {
                unreachable += 1;
                continue;
            }
            enroll.push({ leadId: lead.id, messages: plan.messages });
            if (plan.skipped.EMAIL) channels.emailBlocked += 1;
            if (plan.skipped.WHATSAPP === 'DO_NOT_CONTACT')
                channels.whatsappBlocked += 1;
            if (plan.skipped.WHATSAPP === 'NO_PHONE')
                channels.withoutPhone += 1;
        }

        return {
            view: {
                sequence: { id: sequence.id, name: sequence.name },
                senderProfile: profile,
                requested: requestedIds.length,
                enrolled: enroll.length,
                skipped: {
                    alreadyInRun: taken.size,
                    unreachable,
                    notFound: requestedIds.length - leads.length,
                },
                channels,
                messages: summariseMessages(enroll),
                firstSendAt: enroll.length > 0 ? dayZero : null,
                lastSendAt: lastDueAt(enroll),
                dryRun: input.dryRun,
                dayMinutes,
            },
            sequence: { id: sequence.id, key: sequence.key },
            senderProfileId: profile.id,
            importBatchId: input.importBatchId ?? null,
            startAt: dayZero,
            leads: enroll,
        };
    }

    /** The leads asked for, once each: an upload's people, or the ones picked. */
    private async requestedLeadIds(input: RunInput): Promise<number[]> {
        if (input.importBatchId !== undefined) {
            const batch = await this.runs.findBatch(input.importBatchId);
            if (!batch)
                throw new NotFoundException('That upload does not exist');
            if (batch.status !== 'CONFIRMED')
                throw new ConflictException(
                    'Confirm the upload first: only a saved upload can be started as a run',
                );
            const ids = await this.runs.batchLeadIds(batch.id);
            if (ids.length === 0)
                throw new ConflictException('That upload has no leads to run');
            if (ids.length > MAX_RUN_LEADS)
                throw new BadRequestException(
                    `A run takes at most ${MAX_RUN_LEADS} leads`,
                );
            return ids;
        }
        return [...new Set(input.leadIds ?? [])];
    }

    // --- Looking at runs ---

    async list(query: ListRunsQuery): Promise<Page<RunSummary>> {
        const { items, total } = await this.runs.listRuns(query);
        return { items, total, page: query.page, pageSize: query.pageSize };
    }

    async get(id: number): Promise<RunDetail> {
        const run = await this.runs.findRun(id);
        if (!run) throw new NotFoundException('Run not found');
        const steps = await this.runs.runSequenceSteps(run.sequence.id);
        return { ...run, days: await this.runs.runDays(id, steps) };
    }

    async leads(
        id: number,
        query: ListRunLeadsQuery,
    ): Promise<Page<RunLeadRow>> {
        if (!(await this.runs.findRun(id)))
            throw new NotFoundException('Run not found');
        const { items, total } = await this.runs.listRunLeads(id, query);
        return { items, total, page: query.page, pageSize: query.pageSize };
    }

    async timeline(leadId: number): Promise<TimelineEnrollment[]> {
        if (!(await this.runs.leadExists(leadId)))
            throw new NotFoundException('Lead not found');
        return this.runs.leadTimeline(leadId);
    }

    // --- Pausing, resuming and ending ---

    async pause(
        id: number,
        actor: AuthUser,
        ip: string | null,
    ): Promise<RunSummary> {
        if (!(await this.runs.pause(id, new Date())))
            await this.refuse(id, 'paused');
        await this.record('run.pause', id, actor, ip);
        return (await this.runs.findRun(id))!;
    }

    async resume(
        id: number,
        actor: AuthUser,
        ip: string | null,
    ): Promise<RunSummary> {
        const shifted = await this.runs.resume(id, new Date());
        if (shifted === null) await this.refuse(id, 'resumed');
        await this.record('run.resume', id, actor, ip, {
            pausedForSeconds: Math.round((shifted ?? 0) / 1000),
        });
        return (await this.runs.findRun(id))!;
    }

    async cancel(
        id: number,
        actor: AuthUser,
        ip: string | null,
    ): Promise<RunSummary> {
        const result = await this.runs.cancel(id, new Date());
        if (!result) await this.refuse(id, 'cancelled');
        await this.record('run.cancel', id, actor, ip, {
            cancelledMessages: result?.cancelledMessages ?? 0,
        });
        return (await this.runs.findRun(id))!;
    }

    /** Takes a lead out of every run they are in. */
    async stopLead(
        leadId: number,
        actor: AuthUser,
        ip: string | null,
    ): Promise<{ stopped: number; cancelledMessages: number }> {
        if (!(await this.runs.leadExists(leadId)))
            throw new NotFoundException('Lead not found');
        const result = await this.runs.stopLead(leadId, new Date());
        if (result.stopped === 0)
            throw new ConflictException('This lead is not in a run');
        await this.audit.record({
            userId: actor.id,
            action: 'lead.stop',
            entity: 'lead',
            entityId: leadId,
            detail: result,
            ip,
        });
        return result;
    }

    /** Says why a run could not be paused, resumed or cancelled. */
    private async refuse(id: number, verb: string): Promise<never> {
        const run = await this.runs.findRun(id);
        if (!run) throw new NotFoundException('Run not found');
        throw new ConflictException(
            `A run that is ${run.status.toLowerCase()} cannot be ${verb}`,
        );
    }

    private record(
        action: string,
        id: number,
        actor: AuthUser,
        ip: string | null,
        detail?: Record<string, number>,
    ): Promise<void> {
        return this.audit.record({
            userId: actor.id,
            action,
            entity: 'run',
            entityId: id,
            ...(detail ? { detail } : {}),
            ip,
        });
    }
}

function summariseMessages(enroll: LeadToEnroll[]): RunPlanView['messages'] {
    const groups = new Map<string, RunPlanView['messages']['byDay'][number]>();
    let total = 0;
    for (const { messages } of enroll) {
        for (const message of messages) {
            total += 1;
            const key = `${message.day}:${message.channel}`;
            const group = groups.get(key);
            if (group) group.count += 1;
            else
                groups.set(key, {
                    day: message.day,
                    channel: message.channel,
                    count: 1,
                    dueAt: message.dueAt,
                });
        }
    }
    return {
        total,
        byDay: [...groups.values()].sort(
            (a, b) => a.day - b.day || a.channel.localeCompare(b.channel),
        ),
    };
}

function lastDueAt(enroll: LeadToEnroll[]): Date | null {
    let last: PlannedMessage['dueAt'] | null = null;
    for (const { messages } of enroll)
        for (const { dueAt } of messages)
            if (!last || dueAt > last) last = dueAt;
    return last;
}

function describeSkipped({ requested, skipped }: RunPlanView): string {
    const parts = [
        skipped.alreadyInRun > 0 &&
            `${skipped.alreadyInRun} already in a run of this sequence`,
        skipped.unreachable > 0 &&
            `${skipped.unreachable} on the do-not-contact list or without a way to reach them`,
        skipped.notFound > 0 && `${skipped.notFound} not found`,
    ].filter(Boolean);
    return parts.length > 0
        ? `${requested} asked for; ${parts.join(', ')}.`
        : 'there is no one to enrol.';
}
