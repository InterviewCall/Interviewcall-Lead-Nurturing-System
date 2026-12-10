import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { signUnsubscribeToken } from '@app/common';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    StopReason,
    SuppressionReason,
} from '@app/prisma';
import request from 'supertest';
import { loadConfig } from '../src/config/app.config.js';
import {
    api,
    buildApp,
    login,
    ORIGIN,
    type FakeDatabase,
} from './support/harness.js';
import { createRunFixture, type RunFixture } from './support/run-fixture.js';

/** Unsubscribing, the do-not-contact list and delivery counts over HTTP, against a real MySQL. */
describe.skipIf(!process.env.DATABASE_URL)(
    'stopping rules and delivery tracking (HTTP, MySQL)',
    () => {
        let db: DatabaseService;
        let f: RunFixture;
        let app: NestExpressApplication;
        let admin: Awaited<ReturnType<typeof login>>['agent'];
        let operator: Awaited<ReturnType<typeof login>>['agent'];
        const secret = loadConfig().unsubscribe.secret;

        beforeAll(async () => {
            db = new DatabaseService();
            await db.onModuleInit();
            f = await createRunFixture(db);
            app = await buildApp(db as unknown as FakeDatabase);
            admin = (await login(app, f.admin.email)).agent;
            operator = (await login(app, f.operator.email)).agent;
        });

        afterAll(async () => {
            await app.close();
            await f.cleanup();
        });

        const post = (agent: typeof admin, path: string, body?: object) =>
            agent.post(api(path)).set('Origin', ORIGIN).send(body);
        const base = () => ({
            sequenceId: f.sequence.id,
            senderProfileId: f.profile.id,
        });

        /** A run of fresh leads on the test clock, whose Day 0 is due now. */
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
            return { leads, run: res.body.run as { id: number } };
        }

        const messagesOf = (leadId: number) =>
            db.message.findMany({
                where: { enrollment: { leadId } },
                orderBy: [{ day: 'asc' }, { channel: 'asc' }],
            });
        const enrollmentOf = (leadId: number) =>
            db.enrollment.findFirstOrThrow({
                where: { leadId },
                orderBy: { id: 'desc' },
            });
        const entriesFor = (address: string) =>
            db.suppression.findMany({ where: { address } });
        const linkFor = async (leadId: number) => {
            const [first] = await messagesOf(leadId);
            return `/u/${signUnsubscribeToken(secret, first!.id)}`;
        };

        describe('the unsubscribe link', () => {
            it('shows a button and changes nothing when it is only opened', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const res = await request(app.getHttpServer()).get(
                    api(await linkFor(lead!.id)),
                );
                expect(res.status).toBe(200);
                expect(res.headers['content-type']).toMatch(/text\/html/);
                expect(res.headers['cache-control']).toBe('no-store');
                expect(res.text).toContain('Yes, unsubscribe me');
                // The address is shown masked, never whole.
                expect(res.text).not.toContain(lead!.email);
                expect(await entriesFor(lead!.email)).toHaveLength(0);
                expect((await enrollmentOf(lead!.id)).status).toBe(
                    EnrollmentStatus.ACTIVE,
                );
            });

            it('unsubscribes on the click: the address is listed and the sequence stops', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const path = await linkFor(lead!.id);
                const res = await request(app.getHttpServer()).post(api(path));
                expect(res.status).toBe(200);
                expect(res.text).toContain('You are unsubscribed');

                const [entry] = await entriesFor(lead!.email);
                expect(entry).toMatchObject({
                    channel: Channel.EMAIL,
                    reason: SuppressionReason.UNSUBSCRIBED,
                    createdById: null,
                });
                const enrollment = await enrollmentOf(lead!.id);
                expect(enrollment.status).toBe(EnrollmentStatus.STOPPED);
                expect(enrollment.stopReason).toBe(StopReason.UNSUBSCRIBED);
                expect(enrollment.activeKey).toBeNull();
                const messages = await messagesOf(lead!.id);
                expect(
                    messages.every((m) => m.status === MessageStatus.CANCELLED),
                ).toBe(true);
                expect(messages[0]!.lastError).toBe('Unsubscribed');

                const audit = await db.auditLog.findFirst({
                    where: {
                        action: 'lead.unsubscribe',
                        entityId: String(lead!.id),
                    },
                });
                expect(audit).toMatchObject({ userId: null });
            });

            it('leaves what was already sent alone', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const [first] = await messagesOf(lead!.id);
                await db.message.update({
                    where: { id: first!.id },
                    data: {
                        status: MessageStatus.DELIVERED,
                        sentAt: new Date(),
                    },
                });
                await request(app.getHttpServer()).post(
                    api(await linkFor(lead!.id)),
                );
                const after = await messagesOf(lead!.id);
                expect(after[0]!.status).toBe(MessageStatus.DELIVERED);
                expect(after.slice(1).every((m) => m.status === 'CANCELLED')).toBe(
                    true,
                );
            });

            it('does nothing new when clicked again, and says so when opened afterwards', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const path = await linkFor(lead!.id);
                await request(app.getHttpServer()).post(api(path));
                const again = await request(app.getHttpServer()).post(api(path));
                expect(again.status).toBe(200);
                expect(again.text).toContain('You are unsubscribed');
                expect(await entriesFor(lead!.email)).toHaveLength(1);
                expect(
                    await db.auditLog.count({
                        where: {
                            action: 'lead.unsubscribe',
                            entityId: String(lead!.id),
                        },
                    }),
                ).toBe(1);

                const opened = await request(app.getHttpServer()).get(api(path));
                expect(opened.text).toContain('You are unsubscribed');
                expect(opened.text).not.toContain('Yes, unsubscribe me');
            });

            it('takes the one-click request mail apps send, from any origin', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const res = await request(app.getHttpServer())
                    .post(api(await linkFor(lead!.id)))
                    .set('Origin', 'https://mail.example')
                    .type('form')
                    .send({ 'List-Unsubscribe': 'One-Click' });
                expect(res.status).toBe(200);
                expect(await entriesFor(lead!.email)).toHaveLength(1);
            });

            it('only affects the person the link was made for', async () => {
                const { leads } = await startRun(2);
                await request(app.getHttpServer()).post(
                    api(await linkFor(leads[0]!.id)),
                );
                expect((await enrollmentOf(leads[1]!.id)).status).toBe(
                    EnrollmentStatus.ACTIVE,
                );
                expect(await entriesFor(leads[1]!.email)).toHaveLength(0);
            });

            it('refuses a forged, damaged or unknown link', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const [first] = await messagesOf(lead!.id);
                const genuine = signUnsubscribeToken(secret, first!.id);
                const [, signature] = genuine.split('.');
                const forged = `${first!.id + 1}.${signature}`;
                const unknown = signUnsubscribeToken(secret, 2_000_000_000);
                for (const token of [forged, 'garbage', unknown, `${genuine}x`]) {
                    const get = await request(app.getHttpServer()).get(
                        api(`/u/${token}`),
                    );
                    const postRes = await request(app.getHttpServer()).post(
                        api(`/u/${token}`),
                    );
                    expect(get.status).toBe(404);
                    expect(get.text).toContain('does not work');
                    expect(postRes.status).toBe(404);
                }
                expect(await entriesFor(lead!.email)).toHaveLength(0);
                expect((await enrollmentOf(lead!.id)).status).toBe(
                    EnrollmentStatus.ACTIVE,
                );
            });

            it('says a test email has nothing to unsubscribe, and unsubscribes no one', async () => {
                const before = await db.suppression.count();
                const token = signUnsubscribeToken(secret, 0);
                const get = await request(app.getHttpServer()).get(
                    api(`/u/${token}`),
                );
                const postRes = await request(app.getHttpServer()).post(
                    api(`/u/${token}`),
                );
                expect(get.status).toBe(200);
                expect(get.text).toContain('test email');
                expect(postRes.status).toBe(200);
                expect(await db.suppression.count()).toBe(before);
            });

            it('blocks both channels afterwards, in new runs and on the lead form', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                await request(app.getHttpServer()).post(
                    api(await linkFor(lead!.id)),
                );

                const preview = await post(admin, '/runs/preview', {
                    leadIds: [lead!.id],
                    ...base(),
                });
                expect(preview.status).toBe(200);
                expect(preview.body.enrolled).toBe(0);
                expect(preview.body.skipped.unreachable).toBe(1);

                const form = await post(operator, '/leads', {
                    fullName: lead!.fullName,
                    email: lead!.email,
                    phone: lead!.phone,
                    sourceId: f.source.id,
                });
                expect(form.status).toBeLessThan(300);
                expect(form.body.doNotContact).toEqual({
                    email: true,
                    whatsapp: true,
                });
            });
        });

        describe('the do-not-contact list', () => {
            it('needs a signed-in user', async () => {
                const res = await request(app.getHttpServer()).get(
                    api('/suppressions'),
                );
                expect(res.status).toBe(401);
            });

            it('adds someone who asked to stop: every run they are in ends', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const res = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email.toUpperCase(),
                    reason: 'UNSUBSCRIBED',
                    note: 'Replied STOP',
                });
                expect(res.status).toBe(200);
                expect(res.body).toMatchObject({
                    added: true,
                    stoppedEnrollments: 1,
                    cancelledMessages: 4,
                    entry: {
                        channel: 'EMAIL',
                        address: lead!.email,
                        reason: 'UNSUBSCRIBED',
                        note: 'Replied STOP',
                        createdBy: { id: f.operator.id },
                        lead: { id: lead!.id },
                    },
                });
                const enrollment = await enrollmentOf(lead!.id);
                expect(enrollment.stopReason).toBe(StopReason.UNSUBSCRIBED);
                expect(
                    await db.auditLog.count({
                        where: {
                            action: 'suppression.add',
                            userId: f.operator.id,
                            entityId: String(res.body.entry.id),
                        },
                    }),
                ).toBe(1);
            });

            it('defaults to "asked us to stop"', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const res = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email,
                });
                expect(res.body.entry.reason).toBe('UNSUBSCRIBED');
            });

            it('blocks only one channel for a manual entry, and leaves the other running', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const res = await post(operator, '/suppressions', {
                    channel: 'WHATSAPP',
                    address: '+91 70446 10338',
                    reason: 'MANUAL',
                });
                expect(res.status).toBe(200);
                expect(res.body.entry.address).toBe('+917044610338');
                expect(res.body.stoppedEnrollments).toBe(0);

                const messages = await messagesOf(lead!.id);
                for (const message of messages)
                    expect(message.status).toBe(
                        message.channel === Channel.WHATSAPP
                            ? MessageStatus.CANCELLED
                            : MessageStatus.SCHEDULED,
                    );
                expect((await enrollmentOf(lead!.id)).status).toBe(
                    EnrollmentStatus.ACTIVE,
                );
                // Everyone in these tests shares one number: clear it so the others are not blocked.
                await db.suppression.deleteMany({
                    where: { address: '+917044610338' },
                });
            });

            it('says so when the address is already listed, and lets a stronger reason replace a weaker one', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const first = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email,
                    reason: 'MANUAL',
                });
                expect(first.body.added).toBe(true);
                expect((await enrollmentOf(lead!.id)).status).toBe(
                    EnrollmentStatus.ACTIVE,
                );

                const same = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email,
                    reason: 'MANUAL',
                });
                expect(same.body.added).toBe(false);
                expect(same.body.entry.id).toBe(first.body.entry.id);

                const stronger = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email,
                    reason: 'UNSUBSCRIBED',
                });
                expect(stronger.body.added).toBe(false);
                expect(stronger.body.entry.reason).toBe('UNSUBSCRIBED');
                expect(stronger.body.stoppedEnrollments).toBe(1);
                expect(await entriesFor(lead!.email)).toHaveLength(1);
            });

            it('never weakens a complaint', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                await db.suppression.create({
                    data: {
                        channel: Channel.EMAIL,
                        address: lead!.email,
                        reason: SuppressionReason.COMPLAINED,
                    },
                });
                const res = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email,
                    reason: 'MANUAL',
                });
                expect(res.body.entry.reason).toBe('COMPLAINED');
            });

            it('refuses an address that is not one, saying which field', async () => {
                const email = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: 'not an email',
                });
                const phone = await post(operator, '/suppressions', {
                    channel: 'WHATSAPP',
                    address: '12345',
                });
                for (const res of [email, phone]) {
                    expect(res.status).toBe(400);
                    expect(res.body.errors[0].path).toBe('address');
                }
                expect(
                    (
                        await post(operator, '/suppressions', {
                            channel: 'SMS',
                            address: 'a@b.co',
                        })
                    ).status,
                ).toBe(400);
                expect(
                    (
                        await post(operator, '/suppressions', {
                            channel: 'EMAIL',
                            address: 'a@b.co',
                            reason: 'COMPLAINED',
                        })
                    ).status,
                ).toBe(400);
            });

            it('lists newest first, filters and searches, and links each entry to its lead', async () => {
                const {
                    leads: [one, two],
                } = await startRun(2);
                await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: one!.email,
                    reason: 'MANUAL',
                    note: `found-${f.tag}`,
                });
                await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: two!.email,
                    reason: 'UNSUBSCRIBED',
                });

                const mine = await operator.get(
                    api(`/suppressions?q=.${f.tag}&pageSize=100`),
                );
                expect(mine.status).toBe(200);
                expect(mine.body.total).toBeGreaterThanOrEqual(2);
                const ids = mine.body.items.map((i: { id: number }) => i.id);
                expect(ids).toEqual([...ids].sort((a: number, b: number) => b - a));
                const row = mine.body.items.find(
                    (i: { address: string }) => i.address === one!.email,
                );
                expect(row.lead).toEqual({ id: one!.id, fullName: one!.fullName });

                const byNote = await operator.get(
                    api(`/suppressions?q=found-${f.tag}`),
                );
                expect(byNote.body.items.map((i: { address: string }) => i.address))
                    .toEqual([one!.email]);

                const manual = await operator.get(
                    api(`/suppressions?reason=MANUAL&q=.${f.tag}&pageSize=100`),
                );
                expect(
                    manual.body.items.every(
                        (i: { reason: string }) => i.reason === 'MANUAL',
                    ),
                ).toBe(true);

                const phones = await operator.get(
                    api(`/suppressions?channel=WHATSAPP&q=.${f.tag}`),
                );
                expect(phones.body.items).toEqual([]);

                expect(
                    (await operator.get(api('/suppressions?reason=NOPE'))).status,
                ).toBe(400);
            });

            it('only lets an admin take an entry off, and a run that was stopped stays stopped', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                const added = await post(operator, '/suppressions', {
                    channel: 'EMAIL',
                    address: lead!.email,
                });
                const id = added.body.entry.id as number;

                const refused = await operator
                    .delete(api(`/suppressions/${id}`))
                    .set('Origin', ORIGIN);
                expect(refused.status).toBe(403);
                expect(await entriesFor(lead!.email)).toHaveLength(1);

                const removed = await admin
                    .delete(api(`/suppressions/${id}`))
                    .set('Origin', ORIGIN);
                expect(removed.status).toBe(204);
                expect(await entriesFor(lead!.email)).toHaveLength(0);
                expect((await enrollmentOf(lead!.id)).status).toBe(
                    EnrollmentStatus.STOPPED,
                );
                expect(
                    await db.auditLog.count({
                        where: {
                            action: 'suppression.remove',
                            userId: f.admin.id,
                            entityId: String(id),
                        },
                    }),
                ).toBe(1);

                const missing = await admin
                    .delete(api(`/suppressions/${id}`))
                    .set('Origin', ORIGIN);
                expect(missing.status).toBe(404);

                // They can be put in a new run again.
                const preview = await post(admin, '/runs/preview', {
                    leadIds: [lead!.id],
                    ...base(),
                });
                expect(preview.body.enrolled).toBe(1);
            });
        });

        describe('delivery counts', () => {
            const summary = async (days?: number) =>
                (
                    await operator.get(
                        api(`/delivery/summary${days ? `?days=${days}` : ''}`),
                    )
                ).body;

            it('needs a signed-in user, and a sensible window', async () => {
                const anonymous = await request(app.getHttpServer()).get(
                    api('/delivery/summary'),
                );
                expect(anonymous.status).toBe(401);
                expect(
                    (await operator.get(api('/delivery/summary?days=0'))).status,
                ).toBe(400);
                expect(
                    (await operator.get(api('/delivery/summary?days=x'))).status,
                ).toBe(400);
            });

            it('counts what was sent, delivered, opened, bounced and failed, and leaves dry runs out', async () => {
                const before = await summary();
                const { leads } = await startRun(1);
                const real = await messagesOf(leads[0]!.id);
                const email = real.filter((m) => m.channel === Channel.EMAIL);
                const wa = real.find((m) => m.channel === Channel.WHATSAPP)!;
                await db.message.update({
                    where: { id: email[0]!.id },
                    data: {
                        status: MessageStatus.DELIVERED,
                        deliveredAt: new Date(),
                        openedAt: new Date(),
                        clickedAt: new Date(),
                    },
                });
                await db.message.update({
                    where: { id: email[1]!.id },
                    data: { status: MessageStatus.BOUNCED },
                });
                await db.message.update({
                    where: { id: email[2]!.id },
                    data: { status: MessageStatus.COMPLAINED },
                });
                await db.message.update({
                    where: { id: wa.id },
                    data: { status: MessageStatus.FAILED },
                });

                // A dry run's messages are not counted.
                const dry = await startRun(1, { dryRun: true });
                const dryMessages = await messagesOf(dry.leads[0]!.id);
                await db.message.updateMany({
                    where: { id: { in: dryMessages.map((m) => m.id) } },
                    data: { status: MessageStatus.DELIVERED },
                });

                const after = await summary();
                const delta = (channel: 'EMAIL' | 'WHATSAPP', key: string) =>
                    after.channels[channel][key] - before.channels[channel][key];
                expect(delta('EMAIL', 'delivered')).toBe(1);
                expect(delta('EMAIL', 'opened')).toBe(1);
                expect(delta('EMAIL', 'clicked')).toBe(1);
                expect(delta('EMAIL', 'bounced')).toBe(1);
                expect(delta('EMAIL', 'complained')).toBe(1);
                // Delivered, bounced and complained all left us; the dry run's did not.
                expect(delta('EMAIL', 'sent')).toBe(3);
                expect(delta('WHATSAPP', 'failed')).toBe(1);
                expect(delta('WHATSAPP', 'sent')).toBe(0);
                expect(after.days).toBeNull();
            });

            it('limits itself to a window', async () => {
                const { leads } = await startRun(1);
                const [first] = await messagesOf(leads[0]!.id);
                await db.message.update({
                    where: { id: first!.id },
                    data: {
                        status: MessageStatus.DELIVERED,
                        dueAt: new Date(Date.now() - 40 * 24 * 3600_000),
                    },
                });
                const week = await summary(7);
                const all = await summary();
                expect(week.days).toBe(7);
                expect(week.since).toBeTruthy();
                // Forty days ago is in "all time" but not in the last seven days.
                expect(all.channels.EMAIL.delivered).toBeGreaterThan(
                    week.channels.EMAIL.delivered,
                );
            });
        });

        describe('what the run and lead pages show', () => {
            it('counts opens and clicks on the run, per day, and in the lead timeline', async () => {
                const {
                    leads: [lead],
                    run,
                } = await startRun(1);
                const messages = await messagesOf(lead!.id);
                const day0email = messages.find(
                    (m) => m.day === 0 && m.channel === Channel.EMAIL,
                )!;
                const opened = new Date('2026-12-09T05:00:00Z');
                await db.message.update({
                    where: { id: day0email.id },
                    data: {
                        status: MessageStatus.DELIVERED,
                        deliveredAt: opened,
                        openedAt: opened,
                        clickedAt: opened,
                    },
                });

                const detail = await operator.get(api(`/runs/${run.id}`));
                expect(detail.body.engagement).toEqual({ opened: 1, clicked: 1 });
                const cell = detail.body.days.find(
                    (d: { day: number; channel: string }) =>
                        d.day === 0 && d.channel === 'EMAIL',
                );
                expect(cell.opened).toBe(1);
                expect(cell.counts.DELIVERED).toBe(1);
                const other = detail.body.days.find(
                    (d: { day: number; channel: string }) =>
                        d.day === 1 && d.channel === 'EMAIL',
                );
                expect(other.opened).toBe(0);

                const list = await operator.get(api('/runs?pageSize=100'));
                expect(
                    list.body.items.find((r: { id: number }) => r.id === run.id)
                        .engagement,
                ).toEqual({ opened: 1, clicked: 1 });

                const timeline = await operator.get(
                    api(`/leads/${lead!.id}/timeline`),
                );
                const row = timeline.body[0].messages.find(
                    (m: { id: number }) => m.id === day0email.id,
                );
                expect(row.openedAt).toBe(opened.toISOString());
                expect(row.clickedAt).toBe(opened.toISOString());
                expect(row.delayedAt).toBeNull();
            });

            it('shows why a lead was stopped by an unsubscribe or a complaint', async () => {
                const {
                    leads: [lead],
                } = await startRun();
                await request(app.getHttpServer()).post(
                    api(await linkFor(lead!.id)),
                );
                const timeline = await operator.get(
                    api(`/leads/${lead!.id}/timeline`),
                );
                expect(timeline.body[0]).toMatchObject({
                    status: 'STOPPED',
                    stopReason: 'UNSUBSCRIBED',
                });
            });
        });
    },
);
