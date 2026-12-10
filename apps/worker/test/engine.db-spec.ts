import 'reflect-metadata';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    RunStatus,
    SuppressionReason,
} from '@app/prisma';
import { SendError } from '../src/senders/send-error.js';
import {
    createEngineFixture,
    type EngineFixture,
} from './support/engine-fixture.js';

/** 03:30 UTC is 09:00 in India: the moment the send window opens. */
const T0 = new Date('2026-12-09T03:30:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const ist = (text: string) => new Date(`${text}+05:30`);

describe.skipIf(!process.env.DATABASE_URL)('the sending engine (MySQL)', () => {
    let db: DatabaseService;
    let f: EngineFixture;

    beforeAll(async () => {
        db = new DatabaseService();
        await db.onModuleInit();
        f = await createEngineFixture(db);
    });

    afterAll(async () => {
        await f.cleanup();
        await db.onModuleDestroy?.();
    });

    beforeEach(() => {
        for (const queue of [f.emailQueue, f.whatsappQueue]) {
            queue.jobs.clear();
            queue.waiting = 0;
            queue.failAdd = false;
            queue.existing.clear();
            queue.addBulk.mockClear();
            queue.add.mockClear();
        }
        f.senders.sent.email.length = 0;
        f.senders.sent.whatsapp.length = 0;
        f.senders.behaviour.email = undefined;
        f.senders.behaviour.whatsapp = undefined;
    });

    const idOf = (
        rows: { id: number; day: number; channel: Channel }[],
        day: number,
        channel: Channel,
    ) => rows.find((row) => row.day === day && row.channel === channel)!.id;

    describe('dispatching', () => {
        it("queues what is due, a lead's days in order, and starts the run", async () => {
            const lead = await f.lead('Order');
            const run = await f.run({ leads: [lead], startAt: T0 });

            // Before the start nothing is due.
            let report = await f.dispatcher.tick(minutes(-1));
            expect(report.queued).toEqual({ EMAIL: 0, WHATSAPP: 0 });

            report = await f.dispatcher.tick(T0);
            expect(report.queued).toEqual({ EMAIL: 1, WHATSAPP: 1 });
            expect(
                (await db.run.findUnique({ where: { id: run.id } }))!.status,
            ).toBe(RunStatus.RUNNING);

            const rows = await f.messages(run.id);
            expect(
                rows.filter((m) => m.status === MessageStatus.QUEUED),
            ).toHaveLength(2);
            expect(
                f.emailQueue.jobs.has(
                    `message-${idOf(rows, 0, Channel.EMAIL)}`,
                ),
            ).toBe(true);
            expect(
                f.whatsappQueue.jobs.has(
                    `message-${idOf(rows, 0, Channel.WHATSAPP)}`,
                ),
            ).toBe(true);

            // Day 1 is due a minute later, but Day 0 has not been sent yet, so it waits.
            report = await f.dispatcher.tick(minutes(1));
            expect(report.queued).toEqual({ EMAIL: 0, WHATSAPP: 0 });

            await f.sender.send(
                idOf(rows, 0, Channel.EMAIL),
                false,
                minutes(1),
            );
            await f.sender.send(
                idOf(rows, 0, Channel.WHATSAPP),
                false,
                minutes(1),
            );
            report = await f.dispatcher.tick(minutes(2));
            expect(report.queued).toEqual({ EMAIL: 1, WHATSAPP: 0 });
        });

        it('lets two dispatchers run together without queueing a message twice', async () => {
            const leads = [
                await f.lead('RaceA'),
                await f.lead('RaceB'),
                await f.lead('RaceC'),
            ];
            const run = await f.run({ leads, startAt: T0 });
            const [a, b] = await Promise.all([
                f.dispatcher.tick(T0),
                f.dispatcher.tick(T0),
            ]);
            expect(a.queued.EMAIL + b.queued.EMAIL).toBe(3);
            expect(a.queued.WHATSAPP + b.queued.WHATSAPP).toBe(3);
            const rows = await f.messages(run.id);
            expect(
                rows.filter((m) => m.status === MessageStatus.QUEUED),
            ).toHaveLength(6);
        });

        it('only sends a run on the real calendar inside the send window, but a test-clock run at any hour', async () => {
            const lead = await f.lead('Window');
            const real = await f.run({
                leads: [lead],
                startAt: ist('2026-12-09T10:00:00'),
                dayMinutes: null,
            });
            const night = ist('2026-12-09T22:00:00');
            expect((await f.dispatcher.tick(night)).queued.EMAIL).toBe(0);
            expect(
                await db.message.count({
                    where: { runId: real.id, status: MessageStatus.QUEUED },
                }),
            ).toBe(0);

            const other = await f.lead('Window2');
            await f.run({ leads: [other], startAt: night, dayMinutes: 2 });
            expect((await f.dispatcher.tick(night)).queued.EMAIL).toBe(1);

            // The morning opens the window again for the real run.
            expect(
                (await f.dispatcher.tick(ist('2026-12-10T09:00:00'))).queued
                    .EMAIL,
            ).toBeGreaterThanOrEqual(1);
            await db.run.update({
                where: { id: real.id },
                data: { status: RunStatus.CANCELLED },
            });
        });

        it('does not queue messages of a paused run, a stopped lead or a lead whose run was cancelled', async () => {
            const [p, s, c] = [
                await f.lead('Paused'),
                await f.lead('Stopped'),
                await f.lead('Cancelled'),
            ];
            const paused = await f.run({
                leads: [p],
                startAt: T0,
                status: RunStatus.PAUSED,
            });
            const stopped = await f.run({
                leads: [s],
                startAt: T0,
                status: RunStatus.RUNNING,
            });
            await db.enrollment.update({
                where: { id: stopped.enrollments[0]!.id },
                data: { status: EnrollmentStatus.STOPPED, activeKey: null },
            });
            const cancelled = await f.run({
                leads: [c],
                startAt: T0,
                status: RunStatus.CANCELLED,
            });
            await f.dispatcher.tick(T0);
            for (const run of [paused, stopped, cancelled])
                expect(
                    await db.message.count({
                        where: {
                            runId: run.id,
                            status: { not: MessageStatus.SCHEDULED },
                        },
                    }),
                ).toBe(0);
        });

        it('gives messages back when they cannot be queued, and says so', async () => {
            const lead = await f.lead('Redis');
            const run = await f.run({ leads: [lead], startAt: T0 });
            f.emailQueue.failAdd = true;
            await expect(f.dispatcher.tick(T0)).rejects.toThrow(
                'Redis is down',
            );
            const rows = await f.messages(run.id);
            expect(
                rows.every(
                    (m) =>
                        m.status === MessageStatus.SCHEDULED ||
                        m.channel === Channel.WHATSAPP,
                ),
            ).toBe(true);
            expect(
                rows
                    .filter((m) => m.channel === Channel.EMAIL)
                    .every((m) => m.status === MessageStatus.SCHEDULED),
            ).toBe(true);
            f.emailQueue.failAdd = false;
            await f.dispatcher.tick(T0);
            expect(f.emailQueue.jobs.size).toBeGreaterThan(0);
        });

        it('leaves a channel alone while its queue is backed up', async () => {
            const lead = await f.lead('Backlog');
            await f.run({ leads: [lead], startAt: T0 });
            f.emailQueue.waiting = 5_000;
            const report = await f.dispatcher.tick(T0);
            expect(report.queued.EMAIL).toBe(0);
            expect(report.queued.WHATSAPP).toBe(1);
        });
    });

    describe('sending', () => {
        it("sends an email and a WhatsApp message with the lead's own details, and records them as sent", async () => {
            const lead = await f.lead('Sendy');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const rows = await f.messages(run.id);
            const emailId = idOf(rows, 0, Channel.EMAIL);
            const whatsappId = idOf(rows, 0, Channel.WHATSAPP);

            expect(await f.sender.send(emailId, false, T0)).toBe('sent');
            expect(await f.sender.send(whatsappId, false, T0)).toBe('sent');

            const [email] = f.senders.sent.email;
            expect(email).toMatchObject({
                messageRef: String(emailId),
                to: lead.email,
                subject: 'Hi Sendy (day0-email)',
                from: { name: 'InterviewCall', email: 'nurture@example.com' },
            });
            expect(email!.text).toContain(
                'https://example.com/check?utm_content=day0-email',
            );
            // In HTML the "=" is written as an entity, which a mail app reads back as "=".
            expect(email!.html).toContain('utm_content&#x3D;day0-email');
            expect(email!.html).toContain('You asked to hear from us.');
            expect(email!.html).toContain('Kolkata, India');
            expect(email!.unsubscribeUrl).toMatch(
                new RegExp(`/api/v1/u/${emailId}\\.`),
            );
            expect(f.senders.sent.whatsapp[0]).toMatchObject({
                campaignName: 'Campaign-day0-wa',
                phone: '+917044610338',
                templateParams: ['Sendy'],
            });

            const saved = await db.message.findUniqueOrThrow({
                where: { id: emailId },
            });
            expect(saved).toMatchObject({
                status: MessageStatus.SENT,
                providerMessageId: `ses-${emailId}`,
                attempts: 1,
                lastError: null,
            });
            expect(saved.sentAt).toEqual(T0);
        });

        it('ignores a message that was already handled, so a repeated job sends nothing twice', async () => {
            const lead = await f.lead('Twice');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const id = idOf(await f.messages(run.id), 0, Channel.EMAIL);
            expect(await f.sender.send(id, false, T0)).toBe('sent');
            expect(await f.sender.send(id, false, T0)).toBe('ignored');
            expect(f.senders.sent.email).toHaveLength(1);
        });

        it('does not send a message nobody claimed', async () => {
            const lead = await f.lead('Unclaimed');
            const run = await f.run({ leads: [lead], startAt: T0 });
            const id = idOf(await f.messages(run.id), 0, Channel.EMAIL);
            expect(await f.sender.send(id, false, T0)).toBe('ignored');
            expect(f.senders.sent.email).toHaveLength(0);
        });

        it('puts a message back for later when its run was paused after it was queued, and sends it after the resume', async () => {
            const lead = await f.lead('Pausey');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const id = idOf(await f.messages(run.id), 0, Channel.EMAIL);
            await db.run.update({
                where: { id: run.id },
                data: { status: RunStatus.PAUSED, pausedAt: T0 },
            });
            expect(await f.sender.send(id, false, T0)).toBe('released');
            expect(
                (await db.message.findUniqueOrThrow({ where: { id } })).status,
            ).toBe(MessageStatus.SCHEDULED);
            expect(f.senders.sent.email).toHaveLength(0);

            await db.run.update({
                where: { id: run.id },
                data: { status: RunStatus.RUNNING, pausedAt: null },
            });
            await f.dispatcher.tick(minutes(5));
            expect(await f.sender.send(id, false, minutes(5))).toBe('sent');
        });

        it('cancels a queued message when its run was cancelled or its lead was stopped', async () => {
            const [a, b] = [await f.lead('CancelA'), await f.lead('StopB')];
            const runA = await f.run({ leads: [a], startAt: T0 });
            const runB = await f.run({ leads: [b], startAt: T0 });
            await f.dispatcher.tick(T0);
            const idA = idOf(await f.messages(runA.id), 0, Channel.EMAIL);
            const idB = idOf(await f.messages(runB.id), 0, Channel.EMAIL);
            await db.run.update({
                where: { id: runA.id },
                data: { status: RunStatus.CANCELLED },
            });
            await db.enrollment.update({
                where: { id: runB.enrollments[0]!.id },
                data: { status: EnrollmentStatus.STOPPED, activeKey: null },
            });
            expect(await f.sender.send(idA, false, T0)).toBe('cancelled');
            expect(await f.sender.send(idB, false, T0)).toBe('cancelled');
            expect(f.senders.sent.email).toHaveLength(0);
            expect(
                (await db.message.findUniqueOrThrow({ where: { id: idA } }))
                    .status,
            ).toBe(MessageStatus.CANCELLED);
        });

        it('checks the do-not-contact list again just before sending: an unsubscribe blocks both channels', async () => {
            const lead = await f.lead('Unsub');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const rows = await f.messages(run.id);
            await db.suppression.create({
                data: {
                    channel: Channel.EMAIL,
                    address: lead.email,
                    reason: SuppressionReason.UNSUBSCRIBED,
                },
            });
            expect(
                await f.sender.send(idOf(rows, 0, Channel.EMAIL), false, T0),
            ).toBe('cancelled');
            expect(
                await f.sender.send(idOf(rows, 0, Channel.WHATSAPP), false, T0),
            ).toBe('cancelled');
            expect(f.senders.sent.email).toHaveLength(0);
            expect(f.senders.sent.whatsapp).toHaveLength(0);
            const saved = await db.message.findUniqueOrThrow({
                where: { id: idOf(rows, 0, Channel.WHATSAPP) },
            });
            expect(saved.lastError).toBe('On the do-not-contact list');
        });

        it('lets a hard bounce block only email', async () => {
            const lead = await f.lead('Bounced');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const rows = await f.messages(run.id);
            await db.suppression.create({
                data: {
                    channel: Channel.EMAIL,
                    address: lead.email,
                    reason: SuppressionReason.HARD_BOUNCE,
                },
            });
            expect(
                await f.sender.send(idOf(rows, 0, Channel.EMAIL), false, T0),
            ).toBe('cancelled');
            expect(
                await f.sender.send(idOf(rows, 0, Channel.WHATSAPP), false, T0),
            ).toBe('sent');
        });

        it('does not send a WhatsApp message to a lead whose phone was removed', async () => {
            const lead = await f.lead('NoPhoneNow');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            await db.lead.update({
                where: { id: lead.id },
                data: { phone: null },
            });
            const id = idOf(await f.messages(run.id), 0, Channel.WHATSAPP);
            expect(await f.sender.send(id, false, T0)).toBe('cancelled');
            expect(f.senders.sent.whatsapp).toHaveLength(0);
        });
    });

    describe('when a send goes wrong', () => {
        const queuedEmail = async (name: string) => {
            const lead = await f.lead(name);
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            return idOf(await f.messages(run.id), 0, Channel.EMAIL);
        };

        it('tries a temporary failure again: the message goes back to QUEUED and the job fails so BullMQ retries it', async () => {
            const id = await queuedEmail('Temp');
            f.senders.behaviour.email = async () => {
                throw new SendError('Throttled', 'temporary');
            };
            await expect(f.sender.send(id, false, T0)).rejects.toThrow(
                'Throttled',
            );
            const saved = await db.message.findUniqueOrThrow({ where: { id } });
            expect(saved).toMatchObject({
                status: MessageStatus.QUEUED,
                attempts: 1,
                lastError: 'Throttled',
            });

            f.senders.behaviour.email = undefined;
            expect(await f.sender.send(id, false, T0)).toBe('sent');
            expect(
                (await db.message.findUniqueOrThrow({ where: { id } }))
                    .attempts,
            ).toBe(2);
        });

        it('gives up after the last attempt', async () => {
            const id = await queuedEmail('GiveUp');
            f.senders.behaviour.email = async () => {
                throw new SendError('Still throttled', 'temporary');
            };
            expect(await f.sender.send(id, true, T0)).toBe('failed');
            const saved = await db.message.findUniqueOrThrow({ where: { id } });
            expect(saved.status).toBe(MessageStatus.FAILED);
            expect(saved.lastError).toContain('Still throttled');
        });

        it('fails a refused address at once and does not retry it', async () => {
            const id = await queuedEmail('Refused');
            f.senders.behaviour.email = async () => {
                throw new SendError('Address rejected', 'permanent');
            };
            expect(await f.sender.send(id, false, T0)).toBe('failed');
            expect(
                (await db.message.findUniqueOrThrow({ where: { id } })).status,
            ).toBe(MessageStatus.FAILED);
        });

        it('marks an unclear outcome UNKNOWN and never sends it again', async () => {
            const id = await queuedEmail('Unclear');
            f.senders.behaviour.email = async () => {
                throw new SendError(
                    'Timed out after the request left',
                    'unknown',
                );
            };
            expect(await f.sender.send(id, false, T0)).toBe('unknown');
            expect(
                (await db.message.findUniqueOrThrow({ where: { id } })).status,
            ).toBe(MessageStatus.UNKNOWN);

            f.senders.behaviour.email = undefined;
            expect(await f.sender.send(id, false, T0)).toBe('ignored');
            expect(f.senders.sent.email).toHaveLength(0);
        });

        it('settles a message found mid-send as UNKNOWN instead of sending it again', async () => {
            const id = await queuedEmail('Crashed');
            await db.message.update({
                where: { id },
                data: { status: MessageStatus.SENDING },
            });
            expect(await f.sender.send(id, false, T0)).toBe('unknown');
            expect(f.senders.sent.email).toHaveLength(0);
            expect(
                (await db.message.findUniqueOrThrow({ where: { id } })).status,
            ).toBe(MessageStatus.UNKNOWN);
        });

        it('fails a message whose template cannot be filled in, without calling the provider', async () => {
            const id = await queuedEmail('BadTemplate');
            const message = await db.message.findUniqueOrThrow({
                where: { id },
            });
            const template = await db.template.create({
                data: {
                    key: `broken-${f.tag}`,
                    channel: Channel.EMAIL,
                    subject: 'Hi {{nickname}}',
                    html: '<p>x</p>',
                    text: 'x',
                },
            });
            await db.message.update({
                where: { id },
                data: { templateId: template.id },
            });
            expect(await f.sender.send(id, false, T0)).toBe('failed');
            expect(f.senders.sent.email).toHaveLength(0);
            const saved = await db.message.findUniqueOrThrow({ where: { id } });
            expect(saved.status).toBe(MessageStatus.FAILED);
            expect(saved.lastError).toMatch(/nickname/);
            await db.message.update({
                where: { id },
                data: { templateId: message.templateId },
            });
        });
    });

    describe('a dry run', () => {
        it('records what would be sent and calls no provider', async () => {
            const lead = await f.lead('Dry');
            const run = await f.run({
                leads: [lead],
                startAt: T0,
                dryRun: true,
            });
            await f.dispatcher.tick(T0);
            const rows = await f.messages(run.id);
            const emailId = idOf(rows, 0, Channel.EMAIL);
            const whatsappId = idOf(rows, 0, Channel.WHATSAPP);
            expect(await f.sender.send(emailId, false, T0)).toBe('dry-run');
            expect(await f.sender.send(whatsappId, false, T0)).toBe('dry-run');
            expect(f.senders.sent.email).toHaveLength(0);
            expect(f.senders.sent.whatsapp).toHaveLength(0);

            const saved = await db.message.findUniqueOrThrow({
                where: { id: emailId },
            });
            expect(saved).toMatchObject({
                status: MessageStatus.SENT,
                providerMessageId: `dry-run-${emailId}`,
            });
            const events = await db.messageEvent.findMany({
                where: { messageId: emailId },
            });
            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({ type: 'dry_run' });
            expect(events[0]!.detail).toContain('Hi Dry (day0-email)');
            const wa = await db.messageEvent.findFirstOrThrow({
                where: { messageId: whatsappId },
            });
            expect(wa.detail).toContain('Campaign-day0-wa');
        });

        it('still refuses what a real run would refuse', async () => {
            const lead = await f.lead('DryBlocked');
            const run = await f.run({
                leads: [lead],
                startAt: T0,
                dryRun: true,
            });
            await f.dispatcher.tick(T0);
            await db.suppression.create({
                data: {
                    channel: Channel.EMAIL,
                    address: lead.email,
                    reason: SuppressionReason.COMPLAINED,
                },
            });
            const id = idOf(await f.messages(run.id), 0, Channel.EMAIL);
            expect(await f.sender.send(id, false, T0)).toBe('cancelled');
        });
    });

    describe('a run from start to finish on the test clock', () => {
        it('sends Day 0, 1 and 3 in order, one test day apart, then completes the lead and the run', async () => {
            const [with_, without] = [
                await f.lead('Full'),
                await f.lead('NoPhone', null),
            ];
            const run = await f.run({
                leads: [with_, without],
                startAt: T0,
                dayMinutes: 2,
            });

            // The lead without a phone has no WhatsApp message at all.
            expect(
                (await f.messages(run.id)).filter(
                    (m) => m.channel === Channel.WHATSAPP,
                ),
            ).toHaveLength(1);

            for (let minute = 0; minute <= 8; minute += 1) {
                const now = minutes(minute);
                await f.dispatcher.tick(now);
                for (const queue of [f.emailQueue, f.whatsappQueue]) {
                    for (const job of queue.jobs.values()) {
                        const { messageId } = job.data as { messageId: number };
                        await f.sender.send(messageId, false, now);
                    }
                    queue.jobs.clear();
                }
            }

            const rows = await f.messages(run.id);
            expect(rows.every((m) => m.status === MessageStatus.SENT)).toBe(
                true,
            );
            const dayOf = (
                leadId: number,
                day: number,
                channel = Channel.EMAIL,
            ) => {
                const enrollment = run.enrollments.find(
                    (e) => e.leadId === leadId,
                )!;
                return rows.find(
                    (m) =>
                        m.enrollmentId === enrollment.id &&
                        m.day === day &&
                        m.channel === channel,
                )!;
            };
            expect(dayOf(with_.id, 0).sentAt).toEqual(T0);
            expect(dayOf(with_.id, 1).sentAt).toEqual(minutes(2));
            expect(dayOf(with_.id, 3).sentAt).toEqual(minutes(6));

            const enrollments = await db.enrollment.findMany({
                where: { runId: run.id },
            });
            expect(
                enrollments.every(
                    (e) =>
                        e.status === EnrollmentStatus.COMPLETED &&
                        e.activeKey === null,
                ),
            ).toBe(true);
            expect(
                (await db.run.findUniqueOrThrow({ where: { id: run.id } }))
                    .status,
            ).toBe(RunStatus.COMPLETED);
            expect(
                (await db.run.findUniqueOrThrow({ where: { id: run.id } }))
                    .completedAt,
            ).not.toBeNull();
        });

        it('frees a finished lead for another run of the same sequence', async () => {
            const lead = await f.lead('Again');
            const first = await f.run({
                leads: [lead],
                startAt: T0,
                dayMinutes: 1,
            });
            await db.message.updateMany({
                where: { runId: first.id },
                data: { status: MessageStatus.SENT },
            });
            await f.dispatcher.tick(T0);
            expect(
                (
                    await db.enrollment.findFirstOrThrow({
                        where: { runId: first.id },
                    })
                ).activeKey,
            ).toBeNull();
            await expect(
                f.run({ leads: [lead], startAt: minutes(10) }),
            ).resolves.toBeDefined();
        });
    });

    describe('catching up', () => {
        it("moves a late lead's next day to tomorrow instead of sending two days in one", async () => {
            const lead = await f.lead('Late');
            // Day 0 was due Monday 9:00 IST on the real calendar; the worker was down until Tuesday 10:30.
            const start = ist('2026-12-07T09:00:00');
            const run = await f.run({
                leads: [lead],
                startAt: start,
                dayMinutes: null,
                status: RunStatus.RUNNING,
            });
            const before = await f.messages(run.id);
            const day1 = before.find((m) => m.day === 1)!;
            expect(day1.dueAt).toEqual(ist('2026-12-08T09:00:00'));

            const lateNow = ist('2026-12-08T10:30:00');
            await f.dispatcher.tick(lateNow);
            const sentDay0 = idOf(before, 0, Channel.EMAIL);
            await f.sender.send(sentDay0, false, lateNow);

            // Day 1 was already due, but Day 0 has only just gone out: it waits for tomorrow 9:00.
            const after = await db.message.findUniqueOrThrow({
                where: { id: day1.id },
            });
            expect(after.dueAt).toEqual(ist('2026-12-09T09:00:00'));
            await db.run.update({
                where: { id: run.id },
                data: { status: RunStatus.CANCELLED },
            });
        });

        it('changes nothing for a lead who is on time', async () => {
            const lead = await f.lead('OnTime');
            const start = ist('2026-12-14T09:00:00');
            const run = await f.run({
                leads: [lead],
                startAt: start,
                dayMinutes: null,
                status: RunStatus.RUNNING,
            });
            const before = await f.messages(run.id);
            await db.message.updateMany({
                where: { runId: run.id },
                data: { status: MessageStatus.QUEUED, queuedAt: start },
            });
            await f.sender.send(
                idOf(before, 0, Channel.EMAIL),
                false,
                ist('2026-12-14T09:01:00'),
            );
            const after = await f.messages(run.id);
            expect(after.find((m) => m.day === 1)!.dueAt).toEqual(
                before.find((m) => m.day === 1)!.dueAt,
            );
            await db.run.update({
                where: { id: run.id },
                data: { status: RunStatus.CANCELLED },
            });
        });
    });

    describe('recovering from a crash', () => {
        // Earlier tests leave queued messages behind. Recovery looks at the whole table, so each test here
        // sets its own aside and checks only the messages it made.
        beforeEach(async () => {
            await db.message.updateMany({
                where: {
                    run: { name: `Engine run ${f.tag}` },
                    status: MessageStatus.QUEUED,
                },
                data: { status: MessageStatus.CANCELLED },
            });
        });

        it('queues a message that was claimed long ago and lost its job, and leaves recent or running ones alone', async () => {
            const lead = await f.lead('Stranded');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const rows = await f.messages(run.id);
            const email = idOf(rows, 0, Channel.EMAIL);
            const whatsapp = idOf(rows, 0, Channel.WHATSAPP);
            f.emailQueue.jobs.clear();
            f.whatsappQueue.jobs.clear();

            // Claimed one minute ago: too soon to say it is lost.
            await f.stranded.recover(minutes(1));
            expect(f.emailQueue.jobs.has(`message-${email}`)).toBe(false);
            expect(f.whatsappQueue.jobs.has(`message-${whatsapp}`)).toBe(false);

            // Claimed eleven minutes ago, and the WhatsApp job is still waiting in Redis.
            f.whatsappQueue.existing.set(`message-${whatsapp}`, {
                state: 'delayed',
                removed: false,
            });
            await f.stranded.recover(minutes(11));
            expect(f.emailQueue.jobs.has(`message-${email}`)).toBe(true);
            expect(f.whatsappQueue.jobs.has(`message-${whatsapp}`)).toBe(false);
        });

        it('removes a finished job of the same id first, or queueing again would do nothing', async () => {
            const lead = await f.lead('Finished');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const email = idOf(await f.messages(run.id), 0, Channel.EMAIL);
            f.emailQueue.jobs.clear();
            f.emailQueue.existing.set(`message-${email}`, {
                state: 'failed',
                removed: false,
            });
            await f.stranded.recover(minutes(11));
            expect(f.emailQueue.existing.get(`message-${email}`)!.removed).toBe(
                true,
            );
            expect(f.emailQueue.jobs.has(`message-${email}`)).toBe(true);
        });

        it('settles a message stuck mid-send as UNKNOWN', async () => {
            const lead = await f.lead('Stuck');
            const run = await f.run({ leads: [lead], startAt: T0 });
            await f.dispatcher.tick(T0);
            const id = idOf(await f.messages(run.id), 0, Channel.EMAIL);
            await db.message.update({
                where: { id },
                data: { status: MessageStatus.SENDING },
            });
            const later = new Date(Date.now() + 31 * 60_000);
            const report = await f.stranded.recover(later);
            expect(report.unsettled).toBeGreaterThanOrEqual(1);
            expect(
                (await db.message.findUniqueOrThrow({ where: { id } })).status,
            ).toBe(MessageStatus.UNKNOWN);
        });
    });
});
