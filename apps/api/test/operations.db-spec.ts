import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    RunStatus,
    StopReason,
    SuppressionReason,
} from '@app/prisma';
import { parse } from 'csv-parse/sync';
import request from 'supertest';
import { AlertsService } from '../src/alerts/alerts.service.js';
import {
    api,
    buildApp,
    fakeRedis,
    login,
    ORIGIN,
    type FakeDatabase,
} from './support/harness.js';
import { createRunFixture, type RunFixture } from './support/run-fixture.js';

type Agent = Awaited<ReturnType<typeof login>>['agent'];

/** The CSV a download returned, without the byte-order mark, as rows of cells. */
const rowsOf = (text: string): string[][] =>
    parse(text.replace(/^﻿/, ''), { relax_column_count: true });

/** Failures and retries, the activity log, reports, CSV exports and alerts, over HTTP against a real MySQL. */
describe.skipIf(!process.env.DATABASE_URL)(
    'failures, activity, reports, exports and alerts (HTTP, MySQL)',
    () => {
        let db: DatabaseService;
        let f: RunFixture;
        let app: NestExpressApplication;
        let admin: Agent;
        let operator: Agent;
        let anonymous: ReturnType<typeof request>;

        beforeAll(async () => {
            db = new DatabaseService();
            await db.onModuleInit();
            f = await createRunFixture(db);
            app = await buildApp(db as unknown as FakeDatabase);
            admin = (await login(app, f.admin.email)).agent;
            operator = (await login(app, f.operator.email)).agent;
            anonymous = request(app.getHttpServer());
        });

        afterAll(async () => {
            await app.close();
            await f.cleanup();
        });

        const post = (agent: Agent, path: string, body?: object) =>
            agent.post(api(path)).set('Origin', ORIGIN).send(body);
        const base = () => ({
            sequenceId: f.sequence.id,
            senderProfileId: f.profile.id,
        });

        /** A run of fresh leads on the test clock. Nothing sends: no worker is running in these tests. */
        async function startRun(leadCount = 1, extra: object = {}) {
            const leads = [];
            for (let i = 0; i < leadCount; i += 1)
                leads.push(await f.lead(`Person${i}`));
            const res = await post(admin, '/runs', {
                name: `Run ${f.tag}`,
                leadIds: leads.map((l) => l.id),
                dayMinutes: 30,
                ...base(),
                ...extra,
            });
            expect(res.status).toBe(201);
            return { leads, runId: res.body.run.id as number };
        }

        /** A lead's messages in order: Day 0 email, Day 0 WhatsApp, Day 1 email, Day 3 email. */
        const stepsOf = (runId: number, leadId: number) =>
            db.message.findMany({
                where: { runId, enrollment: { leadId } },
                orderBy: [{ day: 'asc' }, { channel: 'asc' }],
            });
        const set = (id: number, data: object) =>
            db.message.update({ where: { id }, data });
        const enrollmentOf = (runId: number, leadId: number) =>
            db.enrollment.findUniqueOrThrow({
                where: { runId_leadId: { runId, leadId } },
            });

        describe('the failures list', () => {
            let runId: number;
            let ids: Record<string, number>;

            beforeAll(async () => {
                const { leads, runId: id } = await startRun(3);
                runId = id;
                const [a, b, c] = await Promise.all(
                    leads.map((lead) => stepsOf(runId, lead.id)),
                );
                // steps: [day0 email, day0 whatsapp, day1 email, day3 email]
                await set(a![0]!.id, {
                    status: MessageStatus.FAILED,
                    lastError: 'Throttling: Maximum sending rate exceeded',
                });
                await set(b![0]!.id, {
                    status: MessageStatus.FAILED,
                    lastError: 'Invalid recipient',
                });
                await set(a![1]!.id, {
                    status: MessageStatus.FAILED,
                    lastError: 'Template not approved',
                });
                await set(c![1]!.id, { status: MessageStatus.FAILED, lastError: null });
                await set(c![0]!.id, {
                    status: MessageStatus.UNKNOWN,
                    lastError: 'The worker stopped part way',
                });
                await set(c![2]!.id, { status: MessageStatus.BOUNCED });
                await set(b![2]!.id, { status: MessageStatus.COMPLAINED });
                ids = {
                    throttled: a![0]!.id,
                    invalid: b![0]!.id,
                    template: a![1]!.id,
                    blank: c![1]!.id,
                    unknown: c![0]!.id,
                    bounced: c![2]!.id,
                    complained: b![2]!.id,
                };
            });

            const list = (query: string) =>
                operator.get(api(`/messages?runId=${runId}&${query}`));

            it('needs a signed-in person', async () => {
                expect((await anonymous.get(api('/messages'))).status).toBe(401);
                expect((await anonymous.get(api('/messages/reasons'))).status).toBe(401);
                expect((await anonymous.post(api('/messages/retry'))).status).toBe(401);
            });

            it('lists what failed, newest trouble first, with who it was for', async () => {
                const res = await list('');
                expect(res.status).toBe(200);
                expect(res.body.total).toBe(4);
                expect(res.body.items.map((m: { id: number }) => m.id).sort()).toEqual(
                    [ids.throttled, ids.invalid, ids.template, ids.blank].sort(),
                );
                const throttled = res.body.items.find(
                    (m: { id: number }) => m.id === ids.throttled,
                );
                expect(throttled).toMatchObject({
                    status: 'FAILED',
                    channel: 'EMAIL',
                    day: 0,
                    lastError: 'Throttling: Maximum sending rate exceeded',
                    run: { id: runId, dryRun: false },
                    enrollment: { status: 'ACTIVE', stopReason: null },
                });
                expect(throttled.lead.email).toContain(f.tag);
                expect(throttled.templateKey).toContain('day0-email');
            });

            it('shows each of the other states on request', async () => {
                const ids_ = async (status: string) =>
                    (await list(`status=${status}`)).body.items.map(
                        (m: { id: number }) => m.id,
                    );
                expect(await ids_('UNKNOWN')).toEqual([ids.unknown]);
                expect(await ids_('BOUNCED')).toEqual([ids.bounced]);
                expect(await ids_('COMPLAINED')).toEqual([ids.complained]);
            });

            it('narrows by channel, exact reason and free text', async () => {
                expect((await list('channel=WHATSAPP')).body.total).toBe(2);
                expect(
                    (await list(`reason=${encodeURIComponent('Invalid recipient')}`)).body
                        .items.map((m: { id: number }) => m.id),
                ).toEqual([ids.invalid]);
                expect((await list('q=Throttling')).body.total).toBe(1);
                expect((await list('q=nothing-matches-this-zz')).body.total).toBe(0);
                // A message with no error text is found through the label the reasons list gives it.
                expect(
                    (await list(`reason=${encodeURIComponent('(no reason recorded)')}`)).body
                        .items.map((m: { id: number }) => m.id),
                ).toEqual([ids.blank]);
            });

            it('pages the list', async () => {
                const first = await list('pageSize=3&page=1');
                const second = await list('pageSize=3&page=2');
                expect(first.body.items).toHaveLength(3);
                expect(second.body.items).toHaveLength(1);
                expect(first.body.total).toBe(4);
                expect(second.body.page).toBe(2);
            });

            it('turns away what it does not understand', async () => {
                expect((await list('status=SENT')).status).toBe(400);
                expect((await list('pageSize=101')).status).toBe(400);
                expect((await list('colour=red')).status).toBe(400);
            });

            it('counts the reasons, most common first, and names a missing one', async () => {
                const res = await operator.get(api(`/messages/reasons?runId=${runId}`));
                expect(res.status).toBe(200);
                expect(res.body).toHaveLength(4);
                expect(res.body).toContainEqual({ reason: 'Invalid recipient', count: 1 });
                expect(res.body).toContainEqual({ reason: '(no reason recorded)', count: 1 });
                const unknown = await operator.get(
                    api(`/messages/reasons?runId=${runId}&status=UNKNOWN`),
                );
                expect(unknown.body).toEqual([
                    { reason: 'The worker stopped part way', count: 1 },
                ]);
            });
        });

        describe('sending failed messages again', () => {
            it('puts a failed message back to be sent, with a trail', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                const [first] = await stepsOf(runId, lead!.id);
                await set(first!.id, {
                    status: MessageStatus.FAILED,
                    lastError: 'Throttling',
                    attempts: 3,
                    queuedAt: new Date(),
                });
                const before = Date.now();
                const res = await post(operator, '/messages/retry', { ids: [first!.id] });
                expect(res.status).toBe(200);
                expect(res.body).toEqual({ retried: 1, skipped: [] });

                const after = await db.message.findUniqueOrThrow({ where: { id: first!.id } });
                expect(after).toMatchObject({
                    status: MessageStatus.SCHEDULED,
                    lastError: null,
                    attempts: 0,
                    queuedAt: null,
                });
                expect(after.dueAt.getTime()).toBeGreaterThanOrEqual(before - 1000);

                const event = await db.messageEvent.findFirstOrThrow({
                    where: { messageId: first!.id, type: 'retry' },
                });
                expect(event.detail).toContain('Sent again by');

                const audit = await db.auditLog.findFirstOrThrow({
                    where: { action: 'message.retry', userId: f.operator.id },
                    orderBy: { id: 'desc' },
                });
                expect(audit.detail).toMatchObject({ selected: 1, retried: 1, skipped: [] });
            });

            it('is ready for the dispatcher: due, scheduled, lead active, run running', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                await db.run.update({ where: { id: runId }, data: { status: RunStatus.RUNNING } });
                const [first] = await stepsOf(runId, lead!.id);
                await set(first!.id, { status: MessageStatus.FAILED, lastError: 'x' });
                await post(operator, '/messages/retry', { ids: [first!.id] });
                // The same condition the dispatcher uses to find what to send.
                const due = await db.message.findMany({
                    where: {
                        id: first!.id,
                        status: MessageStatus.SCHEDULED,
                        dueAt: { lte: new Date() },
                        enrollment: { status: EnrollmentStatus.ACTIVE },
                        run: { status: RunStatus.RUNNING },
                    },
                });
                expect(due).toHaveLength(1);
            });

            it('sends an unclear one again only when the person says so', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                const [first] = await stepsOf(runId, lead!.id);
                await set(first!.id, { status: MessageStatus.UNKNOWN, lastError: 'Stopped part way' });

                const refused = await post(operator, '/messages/retry', { ids: [first!.id] });
                expect(refused.body).toEqual({
                    retried: 0,
                    skipped: [
                        { reason: 'May already have been sent: confirm to send again', count: 1 },
                    ],
                });
                expect(
                    (await db.message.findUniqueOrThrow({ where: { id: first!.id } })).status,
                ).toBe(MessageStatus.UNKNOWN);

                const allowed = await post(operator, '/messages/retry', {
                    ids: [first!.id],
                    confirmUnknown: true,
                });
                expect(allowed.body.retried).toBe(1);
                expect(
                    (await db.message.findUniqueOrThrow({ where: { id: first!.id } })).status,
                ).toBe(MessageStatus.SCHEDULED);
            });

            it('leaves alone what is not failed, and what does not exist', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                const [first] = await stepsOf(runId, lead!.id);
                await set(first!.id, { status: MessageStatus.SENT });
                const res = await post(operator, '/messages/retry', {
                    ids: [first!.id, 2_000_000_000],
                });
                expect(res.body.retried).toBe(0);
                expect(res.body.skipped).toEqual(
                    expect.arrayContaining([
                        { reason: 'Nothing to retry: it is not failed', count: 1 },
                        { reason: 'Not found', count: 1 },
                    ]),
                );
                expect(
                    (await db.message.findUniqueOrThrow({ where: { id: first!.id } })).status,
                ).toBe(MessageStatus.SENT);
            });

            it('does not send to someone who was stopped, or from a cancelled run, or a dry run', async () => {
                const stopped = await startRun();
                const [m1] = await stepsOf(stopped.runId, stopped.leads[0]!.id);
                await set(m1!.id, { status: MessageStatus.FAILED });
                await db.enrollment.updateMany({
                    where: { runId: stopped.runId },
                    data: {
                        status: EnrollmentStatus.STOPPED,
                        stopReason: StopReason.STAFF_STOPPED,
                        activeKey: null,
                    },
                });

                const cancelled = await startRun();
                const [m2] = await stepsOf(cancelled.runId, cancelled.leads[0]!.id);
                await set(m2!.id, { status: MessageStatus.FAILED });
                await db.run.update({
                    where: { id: cancelled.runId },
                    data: { status: RunStatus.CANCELLED },
                });

                const dry = await startRun(1, { dryRun: true });
                const [m3] = await stepsOf(dry.runId, dry.leads[0]!.id);
                await set(m3!.id, { status: MessageStatus.FAILED });

                const res = await post(operator, '/messages/retry', {
                    ids: [m1!.id, m2!.id, m3!.id],
                });
                expect(res.body.retried).toBe(0);
                expect(res.body.skipped).toEqual(
                    expect.arrayContaining([
                        { reason: 'The lead was stopped', count: 1 },
                        { reason: 'The run was cancelled', count: 1 },
                        { reason: 'It was a dry run', count: 1 },
                    ]),
                );
            });

            it('respects the do-not-contact list, channel by channel', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                const [email, whatsapp] = await stepsOf(runId, lead!.id);
                await set(email!.id, { status: MessageStatus.FAILED });
                await set(whatsapp!.id, { status: MessageStatus.FAILED });
                // A bounce on the address blocks email only.
                await db.suppression.create({
                    data: {
                        channel: Channel.EMAIL,
                        address: lead!.email,
                        reason: SuppressionReason.HARD_BOUNCE,
                    },
                });
                const res = await post(operator, '/messages/retry', {
                    ids: [email!.id, whatsapp!.id],
                });
                expect(res.body.retried).toBe(1);
                expect(res.body.skipped).toEqual([
                    { reason: 'On the do-not-contact list', count: 1 },
                ]);
                expect(
                    (await db.message.findUniqueOrThrow({ where: { id: whatsapp!.id } })).status,
                ).toBe(MessageStatus.SCHEDULED);
                expect(
                    (await db.message.findUniqueOrThrow({ where: { id: email!.id } })).status,
                ).toBe(MessageStatus.FAILED);
            });

            it('opens a finished lead and run again when the last message had failed', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                const steps = await stepsOf(runId, lead!.id);
                for (const step of steps)
                    await set(step.id, { status: MessageStatus.SENT, sentAt: new Date() });
                await set(steps[3]!.id, { status: MessageStatus.FAILED, lastError: 'Boom' });
                await db.enrollment.updateMany({
                    where: { runId },
                    data: { status: EnrollmentStatus.COMPLETED, activeKey: null },
                });
                await db.run.update({
                    where: { id: runId },
                    data: { status: RunStatus.COMPLETED, completedAt: new Date() },
                });

                const res = await post(operator, '/messages/retry', { ids: [steps[3]!.id] });
                expect(res.body.retried).toBe(1);
                const enrollment = await enrollmentOf(runId, lead!.id);
                expect(enrollment.status).toBe(EnrollmentStatus.ACTIVE);
                expect(enrollment.activeKey).toBe(`${f.sequence.key}:${lead!.id}`);
                const run = await db.run.findUniqueOrThrow({ where: { id: runId } });
                expect(run).toMatchObject({ status: RunStatus.RUNNING, completedAt: null });
            });

            it('does not reopen a lead who has since joined another run of the sequence', async () => {
                const first = await startRun();
                const lead = first.leads[0]!;
                const steps = await stepsOf(first.runId, lead.id);
                await set(steps[3]!.id, { status: MessageStatus.FAILED });
                await db.enrollment.updateMany({
                    where: { runId: first.runId },
                    data: { status: EnrollmentStatus.COMPLETED, activeKey: null },
                });
                await db.run.update({
                    where: { id: first.runId },
                    data: { status: RunStatus.COMPLETED, completedAt: new Date() },
                });
                const second = await post(admin, '/runs', {
                    name: `Again ${f.tag}`,
                    leadIds: [lead.id],
                    dayMinutes: 30,
                    ...base(),
                });
                expect(second.status).toBe(201);

                const res = await post(operator, '/messages/retry', { ids: [steps[3]!.id] });
                expect(res.body).toEqual({
                    retried: 0,
                    skipped: [
                        { reason: 'The lead is now in another run of this sequence', count: 1 },
                    ],
                });
                expect(
                    (await enrollmentOf(first.runId, lead.id)).status,
                ).toBe(EnrollmentStatus.COMPLETED);
            });

            it('retries everything a filter picks, up to the limit', async () => {
                const { leads, runId } = await startRun(3);
                for (const lead of leads) {
                    const [first, second] = await stepsOf(runId, lead.id);
                    await set(first!.id, { status: MessageStatus.FAILED, lastError: 'Throttling' });
                    await set(second!.id, { status: MessageStatus.FAILED, lastError: 'Template' });
                }
                const narrow = await post(operator, '/messages/retry', {
                    filter: { status: 'FAILED', runId, reason: 'Template' },
                });
                expect(narrow.body.retried).toBe(3);
                const rest = await post(operator, '/messages/retry', {
                    filter: { status: 'FAILED', runId },
                });
                expect(rest.body.retried).toBe(3);
                expect(
                    await db.message.count({ where: { runId, status: MessageStatus.FAILED } }),
                ).toBe(0);
            });

            it('asks for either ids or a filter, and a sensible number', async () => {
                for (const body of [
                    {},
                    { ids: [] },
                    { ids: [1], filter: { status: 'FAILED' } },
                    { ids: ['x'] },
                    { filter: { status: 'SENT' } },
                    { ids: [1], confirmUnknown: 'yes' },
                    { ids: Array.from({ length: 5001 }, (_, i) => i + 1) },
                ])
                    expect(
                        (await post(operator, '/messages/retry', body)).status,
                        JSON.stringify(body).slice(0, 40),
                    ).toBe(400);
            });

            it('may be done by an admin too', async () => {
                const res = await post(admin, '/messages/retry', { ids: [2_000_000_001] });
                expect(res.status).toBe(200);
            });
        });

        describe('the activity log', () => {
            it('is for admins only', async () => {
                expect((await anonymous.get(api('/audit-logs'))).status).toBe(401);
                expect((await operator.get(api('/audit-logs'))).status).toBe(403);
                expect((await operator.get(api('/audit-logs/options'))).status).toBe(403);
                expect((await admin.get(api('/audit-logs'))).status).toBe(200);
            });

            it('lists who did what, and narrows by action, person and text', async () => {
                const byAction = await admin.get(
                    api(`/audit-logs?action=message.retry&userId=${f.operator.id}`),
                );
                expect(byAction.status).toBe(200);
                expect(byAction.body.total).toBeGreaterThan(0);
                for (const item of byAction.body.items) {
                    expect(item.action).toBe('message.retry');
                    expect(item.user).toMatchObject({
                        id: f.operator.id,
                        email: f.operator.email,
                    });
                    expect(item.detail).toHaveProperty('retried');
                }
                const byText = await admin.get(
                    api(`/audit-logs?q=${encodeURIComponent(f.operator.email)}&pageSize=5`),
                );
                expect(byText.body.total).toBeGreaterThan(0);
                const none = await admin.get(api('/audit-logs?q=nobody-zz-1'));
                expect(none.body.total).toBe(0);
            });

            it('narrows by India calendar day', async () => {
                const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
                const now = await admin.get(
                    api(`/audit-logs?userId=${f.operator.id}&from=${today}&to=${today}`),
                );
                expect(now.body.total).toBeGreaterThan(0);
                const old = await admin.get(
                    api(`/audit-logs?userId=${f.operator.id}&from=2000-01-01&to=2000-01-02`),
                );
                expect(old.body.total).toBe(0);
                expect((await admin.get(api('/audit-logs?from=yesterday'))).status).toBe(400);
            });

            it('offers the actions and record types for the filters', async () => {
                const res = await admin.get(api('/audit-logs/options'));
                expect(res.body.actions).toContain('message.retry');
                expect(res.body.entities).toContain('message');
            });

            it('pages, newest first', async () => {
                const res = await admin.get(api('/audit-logs?pageSize=3'));
                expect(res.body.items.length).toBeLessThanOrEqual(3);
                const times = res.body.items.map((i: { createdAt: string }) =>
                    Date.parse(i.createdAt),
                );
                expect(times).toEqual([...times].sort((a, b) => b - a));
            });
        });

        describe('reports', () => {
            let runId: number;
            let dryRunId: number;

            beforeAll(async () => {
                const { leads, runId: id } = await startRun(3);
                runId = id;
                const now = new Date();
                const [a, b, c] = await Promise.all(
                    leads.map((lead) => stepsOf(runId, lead.id)),
                );
                const common = { dueAt: now, sentAt: now };
                await set(a![0]!.id, {
                    ...common,
                    status: MessageStatus.DELIVERED,
                    deliveredAt: now,
                    openedAt: now,
                    clickedAt: now,
                });
                await set(b![0]!.id, { ...common, status: MessageStatus.BOUNCED });
                await set(c![0]!.id, { ...common, status: MessageStatus.FAILED });
                await set(a![1]!.id, { ...common, status: MessageStatus.SENT });
                await db.enrollment.updateMany({
                    where: { runId, leadId: leads[1]!.id },
                    data: {
                        status: EnrollmentStatus.STOPPED,
                        stopReason: StopReason.UNSUBSCRIBED,
                        stoppedAt: now,
                        activeKey: null,
                    },
                });
                await db.suppression.create({
                    data: {
                        channel: Channel.EMAIL,
                        address: `report.${f.tag}@example.com`,
                        reason: SuppressionReason.COMPLAINED,
                    },
                });

                // A dry run sends nothing, so nothing of it may count.
                const dry = await startRun(1, { dryRun: true });
                dryRunId = dry.runId;
                const [d] = await stepsOf(dryRunId, dry.leads[0]!.id);
                await set(d!.id, {
                    dueAt: now,
                    sentAt: now,
                    status: MessageStatus.DELIVERED,
                    deliveredAt: now,
                });
            });

            it('needs a signed-in person, and a sensible number of days', async () => {
                expect((await anonymous.get(api('/reports/summary'))).status).toBe(401);
                for (const days of ['0', '91', 'x'])
                    expect(
                        (await operator.get(api(`/reports/summary?days=${days}`))).status,
                    ).toBe(400);
            });

            it('gives a row for every day, today last, in India time', async () => {
                const res = await operator.get(api('/reports/summary?days=7'));
                expect(res.status).toBe(200);
                expect(res.body.days).toBe(7);
                expect(res.body.daily).toHaveLength(7);
                const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
                expect(res.body.daily.at(-1).date).toBe(today);
                const dates = res.body.daily.map((d: { date: string }) => d.date);
                expect(dates).toEqual([...dates].sort());
                expect((await operator.get(api('/reports/summary'))).body.daily).toHaveLength(7);
            });

            it('counts what happened today, per channel', async () => {
                const res = await operator.get(api('/reports/summary?days=1'));
                const today = res.body.daily[0].EMAIL;
                expect(today.sent).toBeGreaterThanOrEqual(3);
                expect(today.delivered).toBeGreaterThanOrEqual(1);
                expect(today.bounced).toBeGreaterThanOrEqual(1);
                expect(today.failed).toBeGreaterThanOrEqual(1);
                expect(today.opened).toBeGreaterThanOrEqual(1);
                expect(today.clicked).toBeGreaterThanOrEqual(1);
                expect(res.body.daily[0].WHATSAPP.sent).toBeGreaterThanOrEqual(1);
                // The totals and the day rows use the same days, so they agree.
                expect(res.body.channels.EMAIL.sent).toBe(today.sent);
                expect(res.body.channels.EMAIL.delivered).toBe(today.delivered);
            });

            it('shows how the run did, and leaves a dry run out', async () => {
                const res = await operator.get(api('/reports/summary?days=7'));
                const row = res.body.runs.find((r: { id: number }) => r.id === runId);
                expect(row).toMatchObject({
                    id: runId,
                    leads: 3,
                    sent: 3,
                    delivered: 1,
                    bounced: 1,
                    failed: 1,
                    opened: 1,
                    clicked: 1,
                });
                expect(
                    res.body.runs.some((r: { id: number }) => r.id === dryRunId),
                ).toBe(false);
            });

            it('says why leads stopped and what joined the do-not-contact list', async () => {
                const res = await operator.get(api('/reports/summary?days=7'));
                expect(
                    res.body.stops.find((s: { reason: string }) => s.reason === 'UNSUBSCRIBED')
                        .count,
                ).toBeGreaterThanOrEqual(1);
                expect(
                    res.body.suppressions.find((s: { reason: string }) => s.reason === 'COMPLAINED')
                        .count,
                ).toBeGreaterThanOrEqual(1);
            });
        });

        describe('exports', () => {
            const paths = [
                '/exports/runs/1',
                '/exports/messages',
                '/exports/leads',
                '/exports/do-not-contact',
                '/exports/audit',
                '/exports/delivery',
            ];

            it('are for admins only', async () => {
                for (const path of paths) {
                    expect((await anonymous.get(api(path))).status, path).toBe(401);
                    expect((await operator.get(api(path))).status, path).toBe(403);
                }
            });

            it('give a run as a file: one row for every message, who it was for and what became of it', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun(1);
                const steps = await stepsOf(runId, lead!.id);
                const when = new Date('2026-12-09T10:41:00Z');
                await set(steps[0]!.id, {
                    status: MessageStatus.DELIVERED,
                    dueAt: when,
                    sentAt: when,
                    deliveredAt: when,
                    openedAt: when,
                });
                await set(steps[1]!.id, {
                    status: MessageStatus.FAILED,
                    lastError: 'Template, "not approved"',
                });
                // A name a spreadsheet would run as a formula.
                await db.lead.update({
                    where: { id: lead!.id },
                    data: { fullName: '=HYPERLINK("http://evil.example","x")' },
                });

                const res = await admin.get(api(`/exports/runs/${runId}`));
                expect(res.status).toBe(200);
                expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
                expect(res.headers['content-disposition']).toMatch(
                    new RegExp(`^attachment; filename="run-${runId}-\\d{4}-\\d{2}-\\d{2}\\.csv"$`),
                );
                expect(res.headers['cache-control']).toBe('no-store');
                expect(res.headers['x-export-rows']).toBe('4');
                expect(res.text.startsWith('﻿')).toBe(true);

                const [header, ...rows] = rowsOf(res.text);
                expect(header).toEqual(
                    expect.arrayContaining(['Run', 'Lead', 'Email', 'Status', 'Error']),
                );
                expect(rows).toHaveLength(4);
                const col = (name: string) => header!.indexOf(name);
                const delivered = rows.find((r) => r[col('Status')] === 'Delivered')!;
                expect(delivered[col('Day')]).toBe('0');
                expect(delivered[col('Channel')]).toBe('Email');
                expect(delivered[col('Email')]).toBe(lead!.email);
                expect(delivered[col('Due (IST)')]).toBe('2026-12-09 16:11');
                expect(delivered[col('Opened or read (IST)')]).toBe('2026-12-09 16:11');
                expect(delivered[col('Clicked (IST)')]).toBe('');
                // The formula is defused and the comma and quotes survive.
                expect(delivered[col('Lead')]).toBe(`'=HYPERLINK("http://evil.example","x")`);
                const failed = rows.find((r) => r[col('Status')] === 'Failed')!;
                expect(failed[col('Error')]).toBe('Template, "not approved"');
                expect(failed[col('Channel')]).toBe('WhatsApp');
            });

            it('writes who took each file out, and how many rows it held', async () => {
                const { runId } = await startRun(1);
                await admin.get(api(`/exports/runs/${runId}`));
                const audit = await db.auditLog.findFirstOrThrow({
                    where: { action: 'export.run', userId: f.admin.id },
                    orderBy: { id: 'desc' },
                });
                expect(audit.detail).toMatchObject({ rows: 4, filter: { runId } });
            });

            it('says so when the run does not exist, as an error and not a file', async () => {
                const res = await admin.get(api('/exports/runs/2000000000'));
                expect(res.status).toBe(404);
                expect(res.headers['content-type']).toMatch(/json/);
                expect((await admin.get(api('/exports/runs/abc'))).status).toBe(400);
            });

            it('gives the failures list as it is filtered on screen', async () => {
                const { leads, runId } = await startRun(2);
                const [a, b] = await Promise.all(leads.map((l) => stepsOf(runId, l.id)));
                await set(a![0]!.id, { status: MessageStatus.FAILED, lastError: 'Throttling' });
                await set(b![0]!.id, { status: MessageStatus.FAILED, lastError: 'Invalid' });
                const list = await admin.get(api(`/messages?runId=${runId}&reason=Throttling`));
                const file = await admin.get(
                    api(`/exports/messages?runId=${runId}&reason=Throttling`),
                );
                expect(file.status).toBe(200);
                expect(rowsOf(file.text).length - 1).toBe(list.body.total);
                expect(rowsOf(file.text)[1]![rowsOf(file.text)[0]!.indexOf('Error')]).toBe(
                    'Throttling',
                );
                expect(file.headers['content-disposition']).toContain('messages-failed-');
                const all = await admin.get(api(`/exports/messages?runId=${runId}`));
                expect(rowsOf(all.text).length - 1).toBe(2);
                expect((await admin.get(api('/exports/messages?status=SENT'))).status).toBe(400);
            });

            it('gives every lead, across the pieces it is read in', async () => {
                const total = 2_100;
                await db.lead.createMany({
                    data: Array.from({ length: total }, (_, i) => ({
                        fullName: `Bulk${f.tag} ${i}`,
                        email: `bulk${i}.${f.tag}@example.com`,
                        sourceId: f.source.id,
                    })),
                });
                const res = await admin.get(api(`/exports/leads?q=Bulk${f.tag}`));
                expect(res.status).toBe(200);
                expect(res.headers['x-export-rows']).toBe(String(total));
                const [header, ...rows] = rowsOf(res.text);
                expect(header).toEqual(
                    expect.arrayContaining(['Name', 'Email', 'Phone', 'Source', 'In a run now']),
                );
                expect(rows).toHaveLength(total);
                const emails = rows.map((r) => r[header!.indexOf('Email')]);
                expect(new Set(emails).size).toBe(total);
                expect(rows[0]![header!.indexOf('Source')]).toBe(f.source.name);
                expect(rows[0]![header!.indexOf('In a run now')]).toBe('No');
            });

            it('gives the do-not-contact list with readable reasons', async () => {
                const address = `dnc.${f.tag}@example.com`;
                const added = await post(admin, '/suppressions', {
                    channel: 'EMAIL',
                    address,
                    reason: 'UNSUBSCRIBED',
                    note: 'Asked on a call, "stop"',
                });
                expect(added.status).toBe(200);
                const res = await admin.get(api(`/exports/do-not-contact?q=${f.tag}`));
                const [header, ...rows] = rowsOf(res.text);
                const row = rows.find((r) => r[header!.indexOf('Address')] === address)!;
                expect(row[header!.indexOf('Reason')]).toBe('Asked us to stop');
                expect(row[header!.indexOf('Note')]).toBe('Asked on a call, "stop"');
                expect(row[header!.indexOf('Added by')]).toBe(f.admin.fullName);
                expect(row[header!.indexOf('Channel')]).toBe('Email');
            });

            it('gives the activity log, filtered', async () => {
                const res = await admin.get(
                    api(`/exports/audit?action=message.retry&userId=${f.operator.id}`),
                );
                expect(res.status).toBe(200);
                const [header, ...rows] = rowsOf(res.text);
                expect(rows.length).toBeGreaterThan(0);
                for (const row of rows) {
                    expect(row[header!.indexOf('Action')]).toBe('message.retry');
                    expect(row[header!.indexOf('Email')]).toBe(f.operator.email);
                    expect(() => JSON.parse(row[header!.indexOf('Details')]!)).not.toThrow();
                }
                expect((await admin.get(api('/exports/audit?from=bad'))).status).toBe(400);
            });

            it('gives delivery by day and channel', async () => {
                const res = await admin.get(api('/exports/delivery?days=3'));
                const [header, ...rows] = rowsOf(res.text);
                expect(header![0]).toBe('Day (IST)');
                expect(rows).toHaveLength(6);
                expect(rows.map((r) => r[1])).toEqual([
                    'Email',
                    'WhatsApp',
                    'Email',
                    'WhatsApp',
                    'Email',
                    'WhatsApp',
                ]);
                expect((await admin.get(api('/exports/delivery?days=0'))).status).toBe(400);
            });

            it('writes every download to the activity log', async () => {
                for (const kind of ['leads', 'do-not-contact', 'audit', 'delivery', 'messages'])
                    expect(
                        await db.auditLog.count({
                            where: { action: `export.${kind}`, userId: f.admin.id },
                        }),
                        kind,
                    ).toBeGreaterThan(0);
            });
        });

        describe('alerts', () => {
            const forget = () => {
                (app.get(AlertsService) as unknown as { cached: unknown }).cached = undefined;
            };
            const current = async () => {
                forget();
                const res = await operator.get(api('/alerts'));
                expect(res.status).toBe(200);
                return res.body.alerts as {
                    key: string;
                    severity: string;
                    count?: number;
                    link?: string;
                }[];
            };

            it('needs a signed-in person', async () => {
                expect((await anonymous.get(api('/alerts'))).status).toBe(401);
            });

            it('says sending has stopped when the worker is silent, and not when it reports in', async () => {
                fakeRedis.heartbeat = null;
                const silent = (await current()).find((a) => a.key === 'worker_silent');
                expect(silent).toMatchObject({ severity: 'critical' });
                fakeRedis.heartbeat = new Date().toISOString();
                expect((await current()).some((a) => a.key === 'worker_silent')).toBe(false);
                fakeRedis.heartbeat = null;
            });

            it('lists the worst first', async () => {
                fakeRedis.heartbeat = null;
                const severities = (await current()).map((a) => a.severity);
                const order = { critical: 0, warning: 1, info: 2 } as const;
                expect(severities.map((s) => order[s as keyof typeof order])).toEqual(
                    severities.map((s) => order[s as keyof typeof order]).sort((a, b) => a - b),
                );
            });

            it('spots messages that should have gone and did not, on a running run', async () => {
                fakeRedis.heartbeat = new Date().toISOString();
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                await db.run.update({ where: { id: runId }, data: { status: RunStatus.RUNNING } });
                const [first] = await stepsOf(runId, lead!.id);
                await set(first!.id, { dueAt: new Date(Date.now() - 2 * 3600_000) });
                const late = (await current()).find((a) => a.key === 'messages_late');
                expect(late).toMatchObject({ link: '/runs' });
                expect(late!.count).toBeGreaterThanOrEqual(1);
                // Once the run is paused nobody expects it to send.
                await db.run.update({ where: { id: runId }, data: { status: RunStatus.PAUSED } });
                await set(first!.id, { status: MessageStatus.CANCELLED });
                fakeRedis.heartbeat = null;
            });

            it('points at messages whose outcome is unclear', async () => {
                const {
                    leads: [lead],
                    runId,
                } = await startRun();
                const [first] = await stepsOf(runId, lead!.id);
                await set(first!.id, { status: MessageStatus.UNKNOWN });
                const unclear = (await current()).find((a) => a.key === 'outcome_unclear');
                expect(unclear).toMatchObject({
                    severity: 'warning',
                    link: '/failures?status=UNKNOWN',
                });
                expect(unclear!.count).toBeGreaterThanOrEqual(1);
            });
        });
    },
);
