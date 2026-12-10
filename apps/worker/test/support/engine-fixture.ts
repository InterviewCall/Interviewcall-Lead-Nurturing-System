import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    RunStatus,
    UserRole,
    UserStatus,
} from '@app/prisma';
import { planLead, runDayZero, type PlanStep } from '@app/scheduling';
import { vi } from 'vitest';
import { loadWorkerConfig } from '../../src/config/worker.config.js';
import { DispatchService } from '../../src/engine/dispatch.service.js';
import { EngineRepository } from '../../src/engine/engine.repository.js';
import { SendService } from '../../src/engine/send.service.js';
import { StrandedService } from '../../src/engine/stranded.service.js';
import type {
    EmailSender,
    OutgoingEmail,
} from '../../src/senders/email/email-sender.js';
import type { SendResult } from '../../src/senders/send-error.js';
import type {
    OutgoingWhatsApp,
    WhatsAppSender,
} from '../../src/senders/whatsapp/whatsapp-sender.js';

/** A stand-in for a BullMQ queue that remembers what was added and can be told how full it is. */
export function fakeQueue() {
    const jobs = new Map<string, { name: string; data: unknown }>();
    const queue = {
        waiting: 0,
        failAdd: false,
        existing: new Map<string, { state: string; removed: boolean }>(),
        jobs,
        getWaitingCount: vi.fn(async () => queue.waiting),
        addBulk: vi.fn(
            async (
                items: {
                    name: string;
                    data: unknown;
                    opts: { jobId: string };
                }[],
            ) => {
                if (queue.failAdd) throw new Error('Redis is down');
                for (const item of items)
                    jobs.set(item.opts.jobId, {
                        name: item.name,
                        data: item.data,
                    });
                return items;
            },
        ),
        add: vi.fn(
            async (name: string, data: unknown, opts: { jobId: string }) => {
                jobs.set(opts.jobId, { name, data });
                return {};
            },
        ),
        getJob: vi.fn(async (id: string) => {
            const known = queue.existing.get(id);
            if (!known) return null;
            return {
                getState: async () => known.state,
                remove: async () => {
                    known.removed = true;
                },
            };
        }),
    };
    return queue;
}

export type FakeQueue = ReturnType<typeof fakeQueue>;

/** Senders that record what they were asked to send, and fail when told to. */
export function fakeSenders() {
    const sent = {
        email: [] as OutgoingEmail[],
        whatsapp: [] as OutgoingWhatsApp[],
    };
    const behaviour = {
        email: undefined as undefined | (() => Promise<SendResult>),
        whatsapp: undefined as undefined | (() => Promise<SendResult>),
    };
    const email: EmailSender = {
        async send(message) {
            if (behaviour.email) return behaviour.email();
            sent.email.push(message);
            return { providerMessageId: `ses-${message.messageRef}` };
        },
    };
    const whatsapp: WhatsAppSender = {
        async send(message) {
            if (behaviour.whatsapp) return behaviour.whatsapp();
            sent.whatsapp.push(message);
            return { providerMessageId: `aisensy-${message.messageRef}` };
        },
    };
    return { sent, behaviour, email, whatsapp };
}

export const STEPS = [
    { day: 0, channel: Channel.EMAIL, key: 'day0-email', utm: 'day0-email' },
    { day: 0, channel: Channel.WHATSAPP, key: 'day0-wa', utm: 'day0-wa' },
    { day: 1, channel: Channel.EMAIL, key: 'day1-email', utm: 'day1-email' },
    { day: 3, channel: Channel.EMAIL, key: 'day3-email', utm: 'day3-email' },
] as const;

/**
 * A small sequence, sender, lead source and staff user in a real database, all named with a tag that is
 * unique to the run and removed afterwards.
 */
export async function createEngineFixture(db: DatabaseService) {
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const userId = (
        await db.user.create({
            data: {
                fullName: 'Engine Test',
                email: `engine.${tag}@example.com`,
                phone: '+919999999999',
                passwordHash: 'not-a-real-hash',
                role: UserRole.OPERATOR,
                status: UserStatus.ACTIVE,
            },
        })
    ).id;
    const sourceId = (
        await db.leadSource.create({
            data: {
                name: `Engine source ${tag}`,
                footerText: 'You asked to hear from us.',
            },
        })
    ).id;
    const senderProfileId = (
        await db.senderProfile.create({
            data: {
                name: `Engine sender ${tag}`,
                fromName: 'InterviewCall',
                fromEmail: 'nurture@example.com',
                footer: 'Kolkata, India',
            },
        })
    ).id;

    const templates = new Map<string, number>();
    for (const step of STEPS) {
        const email = step.channel === Channel.EMAIL;
        const template = await db.template.create({
            data: {
                key: `${step.key}-${tag}`,
                channel: step.channel,
                ...(email
                    ? {
                          subject: `Hi {{firstName}} (${step.key})`,
                          html: '<p>{{firstName}} <a href="{{readinessLink}}">go</a></p><p>{{footerText}}</p><p>{{senderFooter}}</p><a href="{{unsubscribeUrl}}">stop</a>',
                          text: '{{firstName}} {{readinessLink}} {{footerText}} {{unsubscribeUrl}}',
                      }
                    : {
                          campaignName: `Campaign-${step.key}`,
                          campaignParams: ['firstName'],
                      }),
            },
        });
        templates.set(step.key, template.id);
    }
    const sequence = await db.sequence.create({
        data: {
            key: `engine-${tag}`,
            name: `Engine sequence ${tag}`,
            linkUrl: 'https://example.com/check',
            steps: {
                create: STEPS.map((step) => ({
                    day: step.day,
                    channel: step.channel,
                    templateId: templates.get(step.key)!,
                    utmContent: step.utm,
                })),
            },
        },
    });
    const planSteps: PlanStep[] = STEPS.map((step) => ({
        day: step.day,
        channel: step.channel,
        templateId: templates.get(step.key)!,
    }));

    const runIds: number[] = [];
    let leadCount = 0;
    const email = (name: string) => `${name}.${tag}@example.com`;

    /** A lead with a phone number unless told otherwise. */
    async function lead(name: string, phone: string | null = '+917044610338') {
        leadCount += 1;
        return db.lead.create({
            data: {
                fullName: `${name} Tester`,
                email: email(`${name.toLowerCase()}${leadCount}`),
                phone,
                sourceId,
            },
        });
    }

    /** A run saved as the API would save it, on the test clock unless `dayMinutes` is null. */
    async function run(args: {
        leads: { id: number; phone: string | null }[];
        startAt: Date;
        dayMinutes?: number | null;
        dryRun?: boolean;
        status?: RunStatus;
    }) {
        const dayMinutes = args.dayMinutes === undefined ? 1 : args.dayMinutes;
        const dayZero = runDayZero(args.startAt, dayMinutes);
        const created = await db.run.create({
            data: {
                name: `Engine run ${tag}`,
                sequenceId: sequence.id,
                senderProfileId,
                createdById: userId,
                status: args.status ?? RunStatus.SCHEDULED,
                startAt: dayZero,
                dryRun: args.dryRun ?? false,
                dayMinutes,
            },
        });
        runIds.push(created.id);
        const enrollments: { id: number; leadId: number }[] = [];
        for (const member of args.leads) {
            const enrollment = await db.enrollment.create({
                data: {
                    runId: created.id,
                    leadId: member.id,
                    sequenceId: sequence.id,
                    activeKey: `${sequence.key}:${member.id}`,
                },
            });
            enrollments.push({ id: enrollment.id, leadId: member.id });
            const plan = planLead(
                planSteps,
                {
                    hasPhone: member.phone !== null,
                    blocked: { EMAIL: false, WHATSAPP: false },
                },
                dayZero,
                dayMinutes,
            );
            await db.message.createMany({
                data: plan.messages.map((message) => ({
                    enrollmentId: enrollment.id,
                    runId: created.id,
                    templateId: message.templateId,
                    day: message.day,
                    channel: message.channel,
                    dueAt: message.dueAt,
                })),
            });
        }
        return { id: created.id, enrollments, dayZero };
    }

    async function messages(runId: number) {
        return db.message.findMany({
            where: { runId },
            orderBy: [
                { enrollmentId: 'asc' },
                { day: 'asc' },
                { channel: 'asc' },
            ],
        });
    }

    async function cleanup() {
        await db.run.deleteMany({ where: { id: { in: runIds } } });
        await db.suppression.deleteMany({
            where: { address: { contains: tag } },
        });
        await db.lead.deleteMany({ where: { sourceId } });
        await db.sequence.deleteMany({ where: { id: sequence.id } });
        await db.template.deleteMany({
            where: { key: { endsWith: `-${tag}` } },
        });
        await db.senderProfile.deleteMany({ where: { id: senderProfileId } });
        await db.leadSource.deleteMany({ where: { id: sourceId } });
        await db.user.deleteMany({ where: { id: userId } });
    }

    // The services under test, wired as the worker wires them but with fake queues and providers.
    const repo = new EngineRepository(db);
    const emailQueue = fakeQueue();
    const whatsappQueue = fakeQueue();
    const senders = fakeSenders();
    const config = loadWorkerConfig({});
    const dispatcher = new DispatchService(
        repo,
        emailQueue as never,
        whatsappQueue as never,
    );
    const sender = new SendService(
        repo,
        senders.email,
        senders.whatsapp,
        config,
    );
    const stranded = new StrandedService(
        repo,
        emailQueue as never,
        whatsappQueue as never,
    );

    return {
        tag,
        userId,
        sourceId,
        sequence,
        email,
        lead,
        run,
        messages,
        cleanup,
        repo,
        emailQueue,
        whatsappQueue,
        senders,
        config,
        dispatcher,
        sender,
        stranded,
        EnrollmentStatus,
    };
}

export type EngineFixture = Awaited<ReturnType<typeof createEngineFixture>>;
