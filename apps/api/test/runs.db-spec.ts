import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { TESTING_SEQUENCE_KEY } from '@app/contracts';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    ImportStatus,
    MessageStatus,
    StopReason,
    SuppressionReason,
} from '@app/prisma';
import { isWithinSendWindow } from '@app/scheduling';
import request from 'supertest';
import {
    TestSendFailed,
    TestSendGateway,
} from '../src/sequences/test-send.gateway.js';
import {
    api,
    buildApp,
    login,
    ORIGIN,
    type FakeDatabase,
} from './support/harness.js';
import { createRunFixture, type RunFixture } from './support/run-fixture.js';

/** The runs, the sequences and the test tools over HTTP, against a real MySQL. */
describe.skipIf(!process.env.DATABASE_URL)('runs (HTTP, MySQL)', () => {
    let db: DatabaseService;
    let f: RunFixture;
    let app: NestExpressApplication;
    let admin: Awaited<ReturnType<typeof login>>['agent'];
    let operator: Awaited<ReturnType<typeof login>>['agent'];
    const gateway = { send: vi.fn() };

    beforeAll(async () => {
        db = new DatabaseService();
        await db.onModuleInit();
        f = await createRunFixture(db);
        app = await buildApp(db as unknown as FakeDatabase, {
            configure: (builder) =>
                builder.overrideProvider(TestSendGateway).useValue(gateway),
        });
        admin = (await login(app, f.admin.email)).agent;
        operator = (await login(app, f.operator.email)).agent;
    });

    afterAll(async () => {
        await app.close();
        await f.cleanup();
    });

    beforeEach(() => gateway.send.mockReset());

    const post = (agent: typeof admin, path: string, body?: object) =>
        agent.post(api(path)).set('Origin', ORIGIN).send(body);
    const base = () => ({
        sequenceId: f.sequence.id,
        senderProfileId: f.profile.id,
    });

    /** A run of fresh leads on the test clock, whose Day 0 is due now. */
    async function startRun(leadCount = 2, extra: object = {}) {
        const leads = [];
        for (let i = 0; i < leadCount; i += 1)
            leads.push(await f.lead(`Starter${i}`));
        const res = await post(admin, '/runs', {
            name: `Run ${f.tag}`,
            leadIds: leads.map((l) => l.id),
            dayMinutes: 30,
            ...base(),
            ...extra,
        });
        expect(res.status).toBe(201);
        return {
            leads,
            run: res.body.run as { id: number },
            plan: res.body.plan,
        };
    }

    describe('options', () => {
        it('says whether the test clock is on and what the send window is', async () => {
            const res = await operator.get(api('/runs/options'));
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({
                testClockAllowed: true,
                maxLeads: 10_000,
                sendWindow: {
                    startHour: 9,
                    endHour: 19,
                    sendHour: 9,
                    timeZone: 'Asia/Kolkata',
                },
            });
        });

        it('needs a signed-in user', async () => {
            const res = await request(app.getHttpServer()).get(
                api('/runs/options'),
            );
            expect(res.status).toBe(401);
        });
    });

    describe('previewing a run', () => {
        it('counts who goes in and who is left out, and why, without saving anything', async () => {
            const [ok, noPhone, unsub, inRun] = [
                await f.lead('Ok'),
                await f.lead('NoPhone', null),
                await f.lead('Unsub'),
                await f.lead('InRun'),
            ];
            await db.suppression.create({
                data: {
                    channel: Channel.EMAIL,
                    address: unsub.email,
                    reason: SuppressionReason.UNSUBSCRIBED,
                },
            });
            const first = await post(admin, '/runs', {
                name: 'First',
                leadIds: [inRun.id],
                dayMinutes: 30,
                ...base(),
            });
            expect(first.status).toBe(201);
            const runsBefore = await db.run.count({
                where: { sequenceId: f.sequence.id },
            });

            const batch = await f.confirmedBatch([ok, noPhone, unsub, inRun]);
            const res = await post(admin, '/runs/preview', {
                importBatchId: batch.id,
                dayMinutes: 30,
                ...base(),
            });

            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({
                requested: 4,
                enrolled: 2,
                skipped: { alreadyInRun: 1, unreachable: 1, notFound: 0 },
                channels: {
                    withoutPhone: 1,
                    emailBlocked: 0,
                    whatsappBlocked: 0,
                },
                dryRun: false,
                dayMinutes: 30,
            });
            // Lead "Ok" gets 4 messages, the one without a phone gets 3.
            expect(res.body.messages.total).toBe(7);
            expect(res.body.messages.byDay).toEqual([
                expect.objectContaining({ day: 0, channel: 'EMAIL', count: 2 }),
                expect.objectContaining({
                    day: 0,
                    channel: 'WHATSAPP',
                    count: 1,
                }),
                expect.objectContaining({ day: 1, channel: 'EMAIL', count: 2 }),
                expect.objectContaining({ day: 3, channel: 'EMAIL', count: 2 }),
            ]);
            expect(
                new Date(res.body.lastSendAt).getTime() -
                    new Date(res.body.firstSendAt).getTime(),
            ).toBe(3 * 30 * 60_000);
            expect(
                await db.run.count({ where: { sequenceId: f.sequence.id } }),
            ).toBe(runsBefore);
        });

        it('blocks only one channel for a bounced address', async () => {
            const bounced = await f.lead('Bounced');
            await db.suppression.create({
                data: {
                    channel: Channel.EMAIL,
                    address: bounced.email,
                    reason: SuppressionReason.HARD_BOUNCE,
                },
            });
            const res = await post(admin, '/runs/preview', {
                leadIds: [bounced.id],
                dayMinutes: 30,
                ...base(),
            });
            expect(res.body.enrolled).toBe(1);
            expect(res.body.channels.emailBlocked).toBe(1);
            expect(res.body.messages.total).toBe(1);
        });

        it('refuses an upload that has not been confirmed', async () => {
            const lead = await f.lead('Unconfirmed');
            const batch = await f.confirmedBatch([lead], ImportStatus.READY);
            const res = await post(admin, '/runs/preview', {
                importBatchId: batch.id,
                ...base(),
            });
            expect(res.status).toBe(409);
            expect(res.body.message).toMatch(/Confirm the upload/);
        });

        it.each([
            ['neither way to pick leads', {}],
            ['both ways', { importBatchId: 1, leadIds: [1] }],
            ['a test day of zero minutes', { leadIds: [1], dayMinutes: 0 }],
            ['a field it does not know', { leadIds: [1], colour: 'blue' }],
        ])('refuses %s', async (_name, body) => {
            const res = await post(admin, '/runs/preview', body);
            expect(res.status).toBe(400);
        });

        it('says when the sequence or the upload does not exist', async () => {
            expect(
                (
                    await post(admin, '/runs/preview', {
                        leadIds: [1],
                        sequenceId: 999_999_999,
                    })
                ).status,
            ).toBe(404);
            expect(
                (
                    await post(admin, '/runs/preview', {
                        importBatchId: 999_999_999,
                        ...base(),
                    })
                ).status,
            ).toBe(404);
            expect(
                (
                    await post(admin, '/runs/preview', {
                        leadIds: [1],
                        senderProfileId: 999_999_999,
                        sequenceId: f.sequence.id,
                    })
                ).status,
            ).toBe(404);
        });
    });

    describe('the testing sequence', () => {
        it('is never the default, but can be chosen by name', async () => {
            const template = await db.template.findFirstOrThrow({
                where: {
                    key: { endsWith: `-${f.tag}` },
                    channel: Channel.EMAIL,
                },
            });
            // The newest sequence in the database, so only the rule can keep it from being picked.
            const testing = await db.sequence.create({
                data: {
                    key: TESTING_SEQUENCE_KEY,
                    version: 900_000 + Math.floor(Math.random() * 90_000),
                    name: `Testing sequence ${f.tag}`,
                    linkUrl: 'https://example.com/check',
                    steps: {
                        create: [
                            {
                                day: 0,
                                channel: Channel.EMAIL,
                                templateId: template.id,
                                utmContent: `testing_${f.tag}`,
                            },
                        ],
                    },
                },
            });
            try {
                const lead = await f.lead('Testing');
                const unnamed = await post(admin, '/runs/preview', {
                    leadIds: [lead.id],
                    dayMinutes: 2,
                    senderProfileId: f.profile.id,
                });
                expect(unnamed.status).toBe(200);
                expect(unnamed.body.sequence.id).not.toBe(testing.id);

                const named = await post(admin, '/runs/preview', {
                    leadIds: [lead.id],
                    dayMinutes: 2,
                    senderProfileId: f.profile.id,
                    sequenceId: testing.id,
                });
                expect(named.status).toBe(200);
                expect(named.body.sequence.id).toBe(testing.id);
            } finally {
                await db.sequence.delete({ where: { id: testing.id } });
            }
        });
    });

    describe('starting a run', () => {
        it('enrols the leads of a confirmed upload with every message they will get', async () => {
            const [a, b] = [
                await f.lead('BatchA'),
                await f.lead('BatchB', null),
            ];
            const batch = await f.confirmedBatch([a, b]);
            const res = await post(operator, '/runs', {
                name: `From upload ${f.tag}`,
                importBatchId: batch.id,
                dayMinutes: 30,
                ...base(),
            });
            expect(res.status).toBe(201);
            const { run, plan } = res.body;
            expect(run).toMatchObject({
                name: `From upload ${f.tag}`,
                status: 'RUNNING',
                dryRun: false,
                dayMinutes: 30,
                importBatchId: batch.id,
                leads: { total: 2, active: 2, completed: 0, stopped: 0 },
                sequence: { id: f.sequence.id },
                senderProfile: { id: f.profile.id },
                createdBy: { id: f.operator.id },
            });
            expect(plan.enrolled).toBe(2);
            expect(run.messages).toEqual({ SCHEDULED: 7 });

            const enrollments = await db.enrollment.findMany({
                where: { runId: run.id },
            });
            expect(enrollments.map((e) => e.activeKey).sort()).toEqual(
                [a.id, b.id].map((id) => `${f.sequence.key}:${id}`).sort(),
            );
            const messages = await db.message.findMany({
                where: { runId: run.id },
            });
            const startAt = new Date(run.startAt).getTime();
            for (const message of messages)
                expect(message.dueAt.getTime()).toBe(
                    startAt + message.day * 30 * 60_000,
                );

            const audit = await db.auditLog.findFirst({
                where: {
                    entity: 'run',
                    entityId: String(run.id),
                    action: 'run.create',
                },
            });
            expect(audit?.userId).toBe(f.operator.id);
        });

        it('waits for the morning when started outside the send window on the real calendar', async () => {
            const lead = await f.lead('Real');
            const res = await post(admin, '/runs', {
                name: 'Real calendar',
                leadIds: [lead.id],
                ...base(),
            });
            expect(res.status).toBe(201);
            const inside = isWithinSendWindow(new Date());
            expect(res.body.run.status).toBe(inside ? 'RUNNING' : 'SCHEDULED');
            if (!inside)
                expect(
                    new Date(res.body.run.startAt).getTime(),
                ).toBeGreaterThan(Date.now());
            await post(admin, `/runs/${res.body.run.id}/cancel`);
        });

        it('does not take a lead that is already in a run of the same sequence', async () => {
            const { leads } = await startRun(1);
            const again = await post(admin, '/runs', {
                name: 'Again',
                leadIds: [leads[0]!.id],
                dayMinutes: 30,
                ...base(),
            });
            expect(again.status).toBe(409);
            expect(again.body.message).toMatch(/already in a run/);
        });

        it('refuses a run with nobody to send to', async () => {
            const unsub = await f.lead('NobodyHome');
            await db.suppression.create({
                data: {
                    channel: Channel.WHATSAPP,
                    address: unsub.email.replace('@', '.'),
                    reason: SuppressionReason.MANUAL,
                },
            });
            await db.suppression.create({
                data: {
                    channel: Channel.EMAIL,
                    address: unsub.email,
                    reason: SuppressionReason.COMPLAINED,
                },
            });
            const res = await post(admin, '/runs', {
                name: 'Nobody',
                leadIds: [unsub.id],
                dayMinutes: 30,
                ...base(),
            });
            expect(res.status).toBe(409);
            expect(res.body.message).toMatch(/Nobody can be put into this run/);
        });

        it('asks for a name', async () => {
            const lead = await f.lead('Nameless');
            expect(
                (
                    await post(admin, '/runs', {
                        name: '  ',
                        leadIds: [lead.id],
                        ...base(),
                    })
                ).status,
            ).toBe(400);
        });

        it('keeps a dry run marked as one', async () => {
            const { run } = await startRun(1, { dryRun: true });
            const got = await operator.get(api(`/runs/${run.id}`));
            expect(got.body.dryRun).toBe(true);
        });

        it('is stopped by a unique key, not just a check, if two runs race for one lead', async () => {
            const lead = await f.lead('Race');
            const results = await Promise.all([
                post(admin, '/runs', {
                    name: 'Race 1',
                    leadIds: [lead.id],
                    dayMinutes: 30,
                    ...base(),
                }),
                post(operator, '/runs', {
                    name: 'Race 2',
                    leadIds: [lead.id],
                    dayMinutes: 30,
                    ...base(),
                }),
            ]);
            expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
            expect(
                await db.enrollment.count({
                    where: { leadId: lead.id, status: EnrollmentStatus.ACTIVE },
                }),
            ).toBe(1);
        });
    });

    describe('the test clock in production', () => {
        it('is refused', async () => {
            const previous = process.env.NODE_ENV;
            const previousSecret = process.env.UNSUBSCRIBE_SECRET;
            process.env.NODE_ENV = 'production';
            // Production refuses to start without one.
            process.env.UNSUBSCRIBE_SECRET = 'a-production-test-secret-0123456789ab';
            let production: NestExpressApplication | undefined;
            try {
                production = await buildApp(db as unknown as FakeDatabase);
                const { agent } = await login(production, f.admin.email);
                const options = await agent.get(api('/runs/options'));
                expect(options.body.testClockAllowed).toBe(false);
                const lead = await f.lead('Prod');
                const res = await agent
                    .post(api('/runs/preview'))
                    .set('Origin', ORIGIN)
                    .send({ leadIds: [lead.id], dayMinutes: 5, ...base() });
                expect(res.status).toBe(400);
                expect(res.body.message).toMatch(/not available in production/);
                // The same preview without it is fine.
                const fine = await agent
                    .post(api('/runs/preview'))
                    .set('Origin', ORIGIN)
                    .send({ leadIds: [lead.id], ...base() });
                expect(fine.status).toBe(200);
            } finally {
                process.env.NODE_ENV = previous;
                if (previousSecret === undefined)
                    delete process.env.UNSUBSCRIBE_SECRET;
                else process.env.UNSUBSCRIBE_SECRET = previousSecret;
                await production?.close();
            }
        });
    });

    describe('reading runs', () => {
        it('lists runs newest first, filtered by status', async () => {
            const { run } = await startRun(1);
            const all = await operator.get(api('/runs?pageSize=100'));
            expect(all.status).toBe(200);
            expect(all.body.items[0].id).toBeGreaterThanOrEqual(run.id);
            const ids = all.body.items.map((r: { id: number }) => r.id);
            expect(ids).toEqual([...ids].sort((x: number, y: number) => y - x));

            const cancelled = await operator.get(
                api('/runs?status=CANCELLED&pageSize=100'),
            );
            expect(
                cancelled.body.items.every(
                    (r: { status: string }) => r.status === 'CANCELLED',
                ),
            ).toBe(true);
            expect((await operator.get(api('/runs?status=NOPE'))).status).toBe(
                400,
            );
        });

        it("shows the day-by-day grid with each day's counts", async () => {
            const { run, leads } = await startRun(2);
            const enrollment = await db.enrollment.findFirstOrThrow({
                where: { runId: run.id, leadId: leads[0]!.id },
            });
            await db.message.updateMany({
                where: {
                    enrollmentId: enrollment.id,
                    day: 0,
                    channel: Channel.EMAIL,
                },
                data: { status: MessageStatus.SENT },
            });
            const res = await operator.get(api(`/runs/${run.id}`));
            expect(res.status).toBe(200);
            expect(
                res.body.days.map(
                    (d: { day: number; channel: string }) =>
                        `${d.day}${d.channel[0]}`,
                ),
            ).toEqual(['0E', '0W', '1E', '3E']);
            const day0 = res.body.days[0];
            expect(day0).toMatchObject({
                templateKey: `day0-email-${f.tag}`,
                counts: { SENT: 1, SCHEDULED: 1 },
            });
            expect(
                new Date(res.body.days[3].firstDueAt).getTime() -
                    new Date(day0.firstDueAt).getTime(),
            ).toBe(3 * 30 * 60_000);
            expect((await operator.get(api('/runs/999999999'))).status).toBe(
                404,
            );
        });

        it('lists the leads of a run with their progress, and finds one by name', async () => {
            const { run, leads } = await startRun(2);
            const res = await operator.get(api(`/runs/${run.id}/leads`));
            expect(res.body.total).toBe(2);
            expect(res.body.items[0]).toMatchObject({
                status: 'ACTIVE',
                lead: { id: leads[0]!.id, email: leads[0]!.email },
                messages: { SCHEDULED: 4 },
            });
            expect(res.body.items[0].nextDueAt).not.toBeNull();
            const found = await operator.get(
                api(
                    `/runs/${run.id}/leads?q=${encodeURIComponent(leads[1]!.email)}`,
                ),
            );
            expect(
                found.body.items.map(
                    (i: { lead: { id: number } }) => i.lead.id,
                ),
            ).toEqual([leads[1]!.id]);
        });
    });

    describe('pausing and resuming', () => {
        it('stops a run and, on resume, moves what is left by as long as it was paused', async () => {
            const { run } = await startRun(1);
            const before = await db.message.findMany({
                where: { runId: run.id },
                orderBy: { id: 'asc' },
            });

            const paused = await post(operator, `/runs/${run.id}/pause`);
            expect(paused.status).toBe(200);
            expect(paused.body.status).toBe('PAUSED');
            expect(paused.body.pausedAt).not.toBeNull();
            expect((await post(operator, `/runs/${run.id}/pause`)).status).toBe(
                409,
            );

            // Pretend the run started a quarter of an hour ago and has been paused for ten minutes.
            await db.run.update({
                where: { id: run.id },
                data: {
                    startAt: new Date(Date.now() - 15 * 60_000),
                    pausedAt: new Date(Date.now() - 10 * 60_000),
                },
            });
            // One message went out before the pause and must not move.
            await db.message.update({
                where: { id: before[0]!.id },
                data: { status: MessageStatus.SENT },
            });

            const resumed = await post(operator, `/runs/${run.id}/resume`);
            expect(resumed.status).toBe(200);
            expect(resumed.body.status).toBe('RUNNING');
            expect(resumed.body.pausedAt).toBeNull();

            const after = await db.message.findMany({
                where: { runId: run.id },
                orderBy: { id: 'asc' },
            });
            expect(after[0]!.dueAt).toEqual(before[0]!.dueAt);
            for (let i = 1; i < after.length; i += 1) {
                const moved =
                    after[i]!.dueAt.getTime() - before[i]!.dueAt.getTime();
                expect(Math.abs(moved - 10 * 60_000)).toBeLessThan(5_000);
            }
            expect(
                (await post(operator, `/runs/${run.id}/resume`)).status,
            ).toBe(409);
        });

        it('moves the start of a run that was paused before it began', async () => {
            const lead = await f.lead('Early');
            const created = await post(admin, '/runs', {
                name: 'Early pause',
                leadIds: [lead.id],
                dayMinutes: 30,
                startAt: new Date(Date.now() + 60 * 60_000).toISOString(),
                ...base(),
            });
            const { id, startAt } = created.body.run;
            expect(created.body.run.status).toBe('SCHEDULED');
            await post(admin, `/runs/${id}/pause`);
            await db.run.update({
                where: { id },
                data: { pausedAt: new Date(Date.now() - 20 * 60_000) },
            });
            const resumed = await post(admin, `/runs/${id}/resume`);
            expect(resumed.body.status).toBe('SCHEDULED');
            expect(
                new Date(resumed.body.startAt).getTime() -
                    new Date(startAt).getTime(),
            ).toBeGreaterThan(19 * 60_000);
        });

        it('says what state a run was in when it cannot be paused', async () => {
            const { run } = await startRun(1);
            await post(admin, `/runs/${run.id}/cancel`);
            const res = await post(admin, `/runs/${run.id}/pause`);
            expect(res.status).toBe(409);
            expect(res.body.message).toMatch(
                /run that is cancelled cannot be paused/,
            );
            expect((await post(admin, '/runs/999999999/pause')).status).toBe(
                404,
            );
        });
    });

    describe('cancelling', () => {
        it('stops every lead, cancels what was not sent, keeps what was, and frees the leads', async () => {
            const { run, leads } = await startRun(2);
            const sent = await db.message.findFirstOrThrow({
                where: { runId: run.id, day: 0, channel: Channel.EMAIL },
            });
            await db.message.update({
                where: { id: sent.id },
                data: { status: MessageStatus.SENT },
            });
            const inFlight = await db.message.findFirstOrThrow({
                where: { runId: run.id, day: 0, channel: Channel.WHATSAPP },
            });
            await db.message.update({
                where: { id: inFlight.id },
                data: { status: MessageStatus.SENDING },
            });

            const res = await post(operator, `/runs/${run.id}/cancel`);
            expect(res.status).toBe(200);
            expect(res.body.status).toBe('CANCELLED');
            expect(res.body.cancelledAt).not.toBeNull();
            expect(res.body.leads).toMatchObject({ active: 0, stopped: 2 });

            const enrollments = await db.enrollment.findMany({
                where: { runId: run.id },
            });
            expect(
                enrollments.every(
                    (e) =>
                        e.status === EnrollmentStatus.STOPPED &&
                        e.stopReason === StopReason.RUN_CANCELLED &&
                        e.activeKey === null,
                ),
            ).toBe(true);
            const rows = await db.message.findMany({
                where: { runId: run.id },
            });
            expect(rows.find((m) => m.id === sent.id)!.status).toBe(
                MessageStatus.SENT,
            );
            expect(rows.find((m) => m.id === inFlight.id)!.status).toBe(
                MessageStatus.SENDING,
            );
            expect(
                rows.filter((m) => m.status === MessageStatus.CANCELLED).length,
            ).toBe(rows.length - 2);

            expect(
                (await post(operator, `/runs/${run.id}/cancel`)).status,
            ).toBe(409);
            const preview = await post(admin, '/runs/preview', {
                leadIds: leads.map((l) => l.id),
                dayMinutes: 30,
                ...base(),
            });
            expect(preview.body.enrolled).toBe(2);
        });
    });

    describe('one lead', () => {
        it('shows what was scheduled and sent to a lead, run by run, with what a dry run recorded', async () => {
            const { run, leads } = await startRun(1, { dryRun: true });
            const message = await db.message.findFirstOrThrow({
                where: { runId: run.id, day: 0, channel: Channel.EMAIL },
            });
            await db.messageEvent.create({
                data: {
                    messageId: message.id,
                    type: 'dry_run',
                    detail: 'Would send "Hi" to someone',
                    providerEventId: `dry-run-${message.id}`,
                    occurredAt: new Date(),
                },
            });
            const res = await operator.get(
                api(`/leads/${leads[0]!.id}/timeline`),
            );
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(1);
            expect(res.body[0]).toMatchObject({
                status: 'ACTIVE',
                run: { id: run.id, dryRun: true },
            });
            expect(
                res.body[0].messages.map((m: { day: number }) => m.day),
            ).toEqual([0, 0, 1, 3]);
            expect(res.body[0].messages[0].events[0]).toMatchObject({
                type: 'dry_run',
            });
            expect(
                (await operator.get(api('/leads/999999999/timeline'))).status,
            ).toBe(404);
        });

        it('takes a lead out of their run and cancels what is left for them only', async () => {
            const { run, leads } = await startRun(2);
            const res = await post(operator, `/leads/${leads[0]!.id}/stop`);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ stopped: 1, cancelledMessages: 4 });

            const stopped = await db.enrollment.findFirstOrThrow({
                where: { runId: run.id, leadId: leads[0]!.id },
            });
            expect(stopped).toMatchObject({
                status: EnrollmentStatus.STOPPED,
                stopReason: StopReason.STAFF_STOPPED,
                activeKey: null,
            });
            const other = await db.enrollment.findFirstOrThrow({
                where: { runId: run.id, leadId: leads[1]!.id },
            });
            expect(other.status).toBe(EnrollmentStatus.ACTIVE);
            expect(
                await db.message.count({
                    where: {
                        enrollmentId: other.id,
                        status: MessageStatus.SCHEDULED,
                    },
                }),
            ).toBe(4);

            const again = await post(operator, `/leads/${leads[0]!.id}/stop`);
            expect(again.status).toBe(409);
            expect((await post(operator, '/leads/999999999/stop')).status).toBe(
                404,
            );
        });
    });

    describe('sequences and templates', () => {
        it('lists sequences with the template each day uses, and the sender profiles', async () => {
            const res = await operator.get(api('/sequences'));
            const sequence = res.body.find(
                (s: { id: number }) => s.id === f.sequence.id,
            );
            expect(
                sequence.steps.map(
                    (s: { day: number; channel: string }) =>
                        `${s.day}${s.channel[0]}`,
                ),
            ).toEqual(['0E', '0W', '1E', '3E']);
            expect(sequence.steps[0].template.key).toBe(`day0-email-${f.tag}`);
            const profiles = await operator.get(api('/sender-profiles'));
            expect(
                profiles.body.some(
                    (p: { id: number }) => p.id === f.profile.id,
                ),
            ).toBe(true);
        });

        it('lists templates without their bodies and gives one in full', async () => {
            const list = await operator.get(api('/templates'));
            const mine = list.body.find(
                (t: { id: number }) => t.id === f.templateIds.get('day0-email'),
            );
            expect(mine).toMatchObject({
                channel: 'EMAIL',
                subject: 'Hi {{firstName}}',
                usedBy: [{ sequenceId: f.sequence.id, day: 0 }],
            });
            expect(mine).not.toHaveProperty('html');
            const one = await operator.get(
                api(`/templates/${f.templateIds.get('day0-email')}`),
            );
            expect(one.body.html).toContain('{{readinessLink}}');
            expect(
                (await operator.get(api('/templates/999999999'))).status,
            ).toBe(404);
        });

        it('fills a template in for an imaginary lead without sending anything', async () => {
            const email = await operator
                .post(
                    api(
                        `/templates/${f.templateIds.get('day0-email')}/preview`,
                    ),
                )
                .set('Origin', ORIGIN)
                .send({ firstName: 'priya' });
            expect(email.status).toBe(200);
            expect(email.body).toMatchObject({
                channel: 'EMAIL',
                subject: 'Hi Priya',
            });
            expect(email.body.text).toContain(
                'https://example.com/check?utm_content=day0-email',
            );

            const whatsapp = await operator
                .post(api(`/templates/${f.templateIds.get('day0-wa')}/preview`))
                .set('Origin', ORIGIN)
                .send({});
            expect(whatsapp.body).toMatchObject({
                channel: 'WHATSAPP',
                campaignName: 'Campaign-day0-wa',
                params: ['Asha'],
            });
            expect(gateway.send).not.toHaveBeenCalled();
        });

        it('sends a test to one address through the worker, for admins only', async () => {
            gateway.send.mockResolvedValue({
                status: 'sent',
                providerMessageId: 'ses-test-1',
            });
            const id = f.templateIds.get('day0-email');
            const res = await post(admin, `/templates/${id}/test-send`, {
                to: 'Someone@Example.com',
                firstName: 'Sam',
                senderProfileId: f.profile.id,
            });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                status: 'sent',
                providerMessageId: 'ses-test-1',
            });
            expect(gateway.send).toHaveBeenCalledWith(
                Channel.EMAIL,
                expect.objectContaining({
                    templateId: id,
                    to: 'someone@example.com',
                    firstName: 'Sam',
                    senderProfileId: f.profile.id,
                    requestedById: f.admin.id,
                }),
            );
            const audit = await db.auditLog.findFirst({
                where: { action: 'template.test_send', userId: f.admin.id },
            });
            expect(audit?.detail).toMatchObject({
                to: expect.stringContaining('***'),
                status: 'sent',
            });

            expect(
                (
                    await post(operator, `/templates/${id}/test-send`, {
                        to: 'a@example.com',
                    })
                ).status,
            ).toBe(403);
        });

        it('reports a test that has not been picked up as queued, and a provider refusal as a bad gateway', async () => {
            const id = f.templateIds.get('day0-email');
            gateway.send.mockResolvedValueOnce({
                status: 'queued',
                providerMessageId: null,
            });
            const queued = await post(admin, `/templates/${id}/test-send`, {
                to: 'a@example.com',
            });
            expect(queued.status).toBe(202);
            expect(queued.body.status).toBe('queued');

            gateway.send.mockRejectedValueOnce(
                new TestSendFailed('Address is not verified'),
            );
            const failed = await post(admin, `/templates/${id}/test-send`, {
                to: 'a@example.com',
            });
            expect(failed.status).toBe(502);
            expect(failed.body.message).toContain('Address is not verified');
        });

        it('turns a phone number into E.164 for WhatsApp, and refuses nonsense for either channel', async () => {
            gateway.send.mockResolvedValue({
                status: 'sent',
                providerMessageId: 'aisensy-1',
            });
            const wa = f.templateIds.get('day0-wa');
            await post(admin, `/templates/${wa}/test-send`, {
                to: '70446 10338',
            });
            expect(gateway.send).toHaveBeenCalledWith(
                Channel.WHATSAPP,
                expect.objectContaining({ to: '+917044610338' }),
            );

            expect(
                (
                    await post(admin, `/templates/${wa}/test-send`, {
                        to: 'not a phone',
                    })
                ).status,
            ).toBe(400);
            expect(
                (
                    await post(
                        admin,
                        `/templates/${f.templateIds.get('day0-email')}/test-send`,
                        { to: 'not an email' },
                    )
                ).status,
            ).toBe(400);
            expect(
                (
                    await post(
                        admin,
                        `/templates/${f.templateIds.get('day0-email')}/test-send`,
                        { to: 'a@example.com', senderProfileId: 999_999_999 },
                    )
                ).status,
            ).toBe(404);
        });
    });
});
