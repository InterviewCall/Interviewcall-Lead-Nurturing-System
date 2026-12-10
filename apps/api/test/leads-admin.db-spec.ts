import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { parse } from 'csv-parse/sync';
import { DatabaseService } from '@app/database';
import { EnrollmentStatus, StopReason } from '@app/prisma';
import {
    api,
    buildApp,
    login,
    ORIGIN,
    type FakeDatabase,
} from './support/harness.js';
import { createRunFixture, type RunFixture } from './support/run-fixture.js';

/** The CSV a download returned, without the byte-order mark, as rows of cells. */
const rowsOf = (text: string): string[][] =>
    parse(text.replace(/^\ufeff/, ''), { relax_column_count: true });

/** Editing and removing leads, editing lead sources and filtering leads by run status, against a real MySQL. */
describe.skipIf(!process.env.DATABASE_URL)(
    'lead and lead source administration (HTTP, MySQL)',
    () => {
        let db: DatabaseService;
        let f: RunFixture;
        let app: NestExpressApplication;
        let admin: Awaited<ReturnType<typeof login>>['agent'];
        let operator: Awaited<ReturnType<typeof login>>['agent'];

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
        const patch = (agent: typeof admin, path: string, body: object) =>
            agent.patch(api(path)).set('Origin', ORIGIN).send(body);
        const remove = (agent: typeof admin, path: string) =>
            agent.delete(api(path)).set('Origin', ORIGIN);

        async function startRun(leadIds: number[]) {
            const res = await post(admin, '/runs', {
                name: `Admin run ${f.tag}`,
                leadIds,
                dayMinutes: 30,
                sequenceId: f.sequence.id,
                senderProfileId: f.profile.id,
            });
            expect(res.status).toBe(201);
            return res.body.run as { id: number };
        }

        describe('filtering leads by run status', () => {
            it('tells apart leads who were never in a run, are in one, finished one and were stopped', async () => {
                const never = await f.lead('Never');
                const active = await f.lead('Active');
                const done = await f.lead('Done');
                const stopped = await f.lead('Stopped');
                const both = await f.lead('Both');
                const run = await startRun([active.id, done.id, stopped.id]);
                const enrollment = (leadId: number) =>
                    db.enrollment.findFirstOrThrow({
                        where: { runId: run.id, leadId },
                    });
                await db.enrollment.update({
                    where: { id: (await enrollment(done.id)).id },
                    data: { status: EnrollmentStatus.COMPLETED, activeKey: null },
                });
                await db.enrollment.update({
                    where: { id: (await enrollment(stopped.id)).id },
                    data: {
                        status: EnrollmentStatus.STOPPED,
                        stopReason: StopReason.STAFF_STOPPED,
                        activeKey: null,
                    },
                });
                // An earlier run that was stopped, and a current one that is going: the current one decides.
                const earlier = await startRun([both.id]);
                await db.enrollment.update({
                    where: {
                        id: (
                            await db.enrollment.findFirstOrThrow({
                                where: { runId: earlier.id, leadId: both.id },
                            })
                        ).id,
                    },
                    data: {
                        status: EnrollmentStatus.STOPPED,
                        stopReason: StopReason.STAFF_STOPPED,
                        activeKey: null,
                    },
                });
                await startRun([both.id]);

                const ids = async (status: string) => {
                    const res = await admin.get(
                        api(`/leads?q=${f.tag}&runStatus=${status}&pageSize=100`),
                    );
                    expect(res.status).toBe(200);
                    return (res.body.items as { id: number }[])
                        .map((l) => l.id)
                        .sort((a, b) => a - b);
                };
                const sorted = (...ids: number[]) => ids.sort((a, b) => a - b);

                expect(await ids('none')).toEqual(sorted(never.id));
                expect(await ids('active')).toEqual(sorted(active.id, both.id));
                expect(await ids('completed')).toEqual(sorted(done.id));
                expect(await ids('stopped')).toEqual(sorted(stopped.id));

                const bad = await admin.get(api('/leads?runStatus=lost'));
                expect(bad.status).toBe(400);

                // The export gives the same people as the list.
                const file = await admin.get(
                    api(`/exports/leads?q=${f.tag}&runStatus=stopped`),
                );
                expect(file.status).toBe(200);
                expect(rowsOf(file.text).length - 1).toBe(1);
                expect(file.text).toContain(stopped.email);
                expect(file.text).not.toContain(active.email);

                await db.run.deleteMany({
                    where: { id: { in: [run.id, earlier.id] } },
                });
            });
        });

        describe('editing a lead', () => {
            it('saves a change, keeps the rest, and records which fields without their values', async () => {
                const lead = await f.lead('Edit');
                const res = await patch(admin, `/leads/${lead.id}`, {
                    fullName: 'Edited Person',
                    company: 'Acme',
                    graduationYear: 2025,
                });
                expect(res.status).toBe(200);
                expect(res.body.changed).toEqual([
                    'fullName',
                    'company',
                    'graduationYear',
                ]);
                const saved = await db.lead.findUniqueOrThrow({
                    where: { id: lead.id },
                });
                expect(saved).toMatchObject({
                    fullName: 'Edited Person',
                    company: 'Acme',
                    graduationYear: 2025,
                    email: lead.email,
                    phone: lead.phone,
                });
                const log = await db.auditLog.findFirstOrThrow({
                    where: { action: 'lead.edit', entityId: String(lead.id) },
                });
                expect(log.detail).toEqual({
                    fields: ['fullName', 'company', 'graduationYear'],
                });

                // Clearing an optional field really clears it.
                const cleared = await patch(admin, `/leads/${lead.id}`, {
                    company: null,
                });
                expect(cleared.status).toBe(200);
                expect(
                    (
                        await db.lead.findUniqueOrThrow({
                            where: { id: lead.id },
                        })
                    ).company,
                ).toBeNull();
            });

            it('refuses an email that another lead has, and a value that would not fit', async () => {
                const a = await f.lead('Clash');
                const b = await f.lead('Other');
                const clash = await patch(admin, `/leads/${a.id}`, {
                    email: b.email.toUpperCase(),
                });
                expect(clash.status).toBe(409);
                const long = await patch(admin, `/leads/${a.id}`, {
                    company: 'x'.repeat(400),
                });
                expect(long.status).toBe(400);
                expect(
                    (await db.lead.findUniqueOrThrow({ where: { id: a.id } }))
                        .email,
                ).toBe(a.email);
            });

            it('lets an operator edit but not remove', async () => {
                const lead = await f.lead('Operator');
                const edited = await patch(operator, `/leads/${lead.id}`, {
                    domain: 'Backend',
                });
                expect(edited.status).toBe(200);
                const removed = await remove(operator, `/leads/${lead.id}`);
                expect(removed.status).toBe(403);
            });
        });

        describe('removing a lead', () => {
            it('removes the lead with their runs, messages and delivery reports, and keeps the do-not-contact entry', async () => {
                const lead = await f.lead('Remove');
                const batch = await f.confirmedBatch([lead]);
                const run = await startRun([lead.id]);
                const enrollment = await db.enrollment.findFirstOrThrow({
                    where: { runId: run.id, leadId: lead.id },
                });
                // Not going any more, so removing is allowed.
                await db.enrollment.update({
                    where: { id: enrollment.id },
                    data: {
                        status: EnrollmentStatus.STOPPED,
                        stopReason: StopReason.STAFF_STOPPED,
                        activeKey: null,
                    },
                });
                const message = await db.message.findFirstOrThrow({
                    where: { enrollmentId: enrollment.id },
                });
                await db.messageEvent.create({
                    data: {
                        messageId: message.id,
                        type: 'DELIVERED',
                        occurredAt: new Date(),
                        providerEventId: `evt-${f.tag}`,
                    },
                });
                await db.suppression.create({
                    data: {
                        channel: 'EMAIL',
                        address: lead.email,
                        reason: 'UNSUBSCRIBED',
                    },
                });

                const res = await remove(admin, `/leads/${lead.id}`);
                expect(res.status).toBe(204);

                expect(
                    await db.lead.findUnique({ where: { id: lead.id } }),
                ).toBeNull();
                expect(
                    await db.enrollment.count({ where: { leadId: lead.id } }),
                ).toBe(0);
                expect(
                    await db.message.count({
                        where: { enrollmentId: enrollment.id },
                    }),
                ).toBe(0);
                expect(
                    await db.messageEvent.count({
                        where: { messageId: message.id },
                    }),
                ).toBe(0);
                // The upload keeps its row, which no longer points at anyone.
                const row = await db.importRow.findFirstOrThrow({
                    where: { batchId: batch.id },
                });
                expect(row.leadId).toBeNull();
                // They stay on the do-not-contact list.
                expect(
                    await db.suppression.count({
                        where: { address: lead.email },
                    }),
                ).toBe(1);
                const log = await db.auditLog.findFirstOrThrow({
                    where: { action: 'lead.delete', entityId: String(lead.id) },
                });
                expect(JSON.stringify(log.detail)).not.toContain(lead.email);

                expect((await remove(admin, `/leads/${lead.id}`)).status).toBe(
                    404,
                );
                await db.run.delete({ where: { id: run.id } });
            });

            it('refuses while the lead is in a run that is still going, and changes nothing', async () => {
                const lead = await f.lead('Busy');
                const run = await startRun([lead.id]);
                const res = await remove(admin, `/leads/${lead.id}`);
                expect(res.status).toBe(409);
                expect(res.body.message).toMatch(/Stop them first/);
                expect(
                    await db.lead.findUnique({ where: { id: lead.id } }),
                ).not.toBeNull();
                expect(
                    await db.message.count({
                        where: { enrollment: { leadId: lead.id } },
                    }),
                ).toBeGreaterThan(0);
                await db.run.delete({ where: { id: run.id } });
            });
        });

        describe('editing a lead source', () => {
            it('changes the footer for mail still to be sent, and a switched-off source stops taking leads', async () => {
                const footer = 'You asked to hear from us, edited.';
                const res = await patch(admin, `/lead-sources/${f.source.id}`, {
                    footerText: footer,
                });
                expect(res.status).toBe(200);
                expect(res.body.footerText).toBe(footer);

                const off = await patch(admin, `/lead-sources/${f.source.id}`, {
                    active: false,
                });
                expect(off.status).toBe(200);
                const add = await post(admin, '/leads', {
                    sourceId: f.source.id,
                    fullName: 'Late Joiner',
                    email: `late.${f.tag}@example.com`,
                });
                expect(add.status).toBe(400);
                await patch(admin, `/lead-sources/${f.source.id}`, {
                    active: true,
                });
            });

            it('refuses a name that another source has', async () => {
                const other = await db.leadSource.create({
                    data: {
                        name: `Other source ${f.tag}`,
                        footerText: 'You asked to hear from us.',
                    },
                });
                const res = await patch(admin, `/lead-sources/${other.id}`, {
                    name: f.source.name,
                });
                expect(res.status).toBe(409);
                await db.leadSource.delete({ where: { id: other.id } });
            });
        });
    },
);
