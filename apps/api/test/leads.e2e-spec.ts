import type { NestExpressApplication } from '@nestjs/platform-express';
import { UserRole } from '@app/prisma';
import request from 'supertest';
import {
    api,
    buildApp,
    createFakeDatabase,
    login,
    ORIGIN,
    seedStaff,
    type FakeDatabase,
} from './support/harness.js';

describe('lead sources and single leads', () => {
    let app: NestExpressApplication;
    let db: FakeDatabase;
    let agent: Awaited<ReturnType<typeof login>>['agent'];
    let sourceId: number;

    beforeEach(async () => {
        db = createFakeDatabase();
        app = await buildApp(db);
        await seedStaff(db);
        ({ agent } = await login(app, 'admin@example.com'));
        const source = await db.leadSource.create({
            data: {
                name: 'WorkR',
                footerText:
                    'You are receiving this because you signed up on WorkR.',
            },
            select: { id: true },
        });
        sourceId = source.id;
    });
    afterEach(() => app.close());

    const post = (body: Record<string, unknown>) =>
        agent
            .post(api('/leads'))
            .set('Origin', ORIGIN)
            .send({ sourceId, ...body });
    const asha = { fullName: 'Asha Rao', email: 'asha@example.com' };

    it('needs a signed-in user', async () => {
        const anonymous = request(app.getHttpServer());
        await anonymous.get(api('/leads')).expect(401);
        await anonymous.get(api('/lead-sources')).expect(401);
    });

    describe('lead sources', () => {
        it('lists them for any staff member', async () => {
            const res = await agent.get(api('/lead-sources')).expect(200);
            expect(res.body).toEqual([
                {
                    id: sourceId,
                    name: 'WorkR',
                    footerText: expect.any(String),
                    active: true,
                },
            ]);
        });

        it('lets an admin add one, once, and keeps a record', async () => {
            const body = {
                name: 'LinkedIn comments',
                footerText: 'You asked for this job link on LinkedIn.',
            };
            const created = await agent
                .post(api('/lead-sources'))
                .set('Origin', ORIGIN)
                .send(body)
                .expect(201);
            expect(created.body).toMatchObject({
                name: 'LinkedIn comments',
                active: true,
            });
            await agent
                .post(api('/lead-sources'))
                .set('Origin', ORIGIN)
                .send(body)
                .expect(409);
            expect(db._auditLogs.map((log) => log.action)).toEqual([
                'lead_source.create',
            ]);
        });

        it('does not let an operator add one', async () => {
            await seedStaff(db, {
                email: 'op@example.com',
                role: UserRole.OPERATOR,
            });
            const { agent: operator } = await login(app, 'op@example.com');
            await operator.get(api('/lead-sources')).expect(200);
            await operator
                .post(api('/lead-sources'))
                .set('Origin', ORIGIN)
                .send({
                    name: 'Another',
                    footerText: 'Some reason to be here.',
                })
                .expect(403);
        });
    });

    describe('POST /leads', () => {
        it('adds a lead with its details cleaned', async () => {
            const res = await post({
                fullName: '  asha   RAO ',
                email: ' Asha@Example.COM ',
                phone: '98765 43210',
                company: 'Acme',
                graduationYear: 2022,
            }).expect(201);

            expect(res.body).toMatchObject({
                outcome: 'NEW',
                warnings: [],
                doNotContact: { email: false, whatsapp: false },
                lead: {
                    fullName: 'asha RAO',
                    email: 'asha@example.com',
                    phone: '+919876543210',
                    company: 'Acme',
                    graduationYear: 2022,
                    source: { id: sourceId, name: 'WorkR' },
                    activeRun: false,
                },
            });
            expect(res.body.lead).not.toHaveProperty('sourceId');
            expect(db._auditLogs[0]).toMatchObject({
                action: 'lead.create',
                entity: 'lead',
            });
        });

        it('keeps a lead whose phone is unusable, and says WhatsApp is skipped', async () => {
            const res = await post({ ...asha, phone: '12345' }).expect(201);
            expect(res.body.lead.phone).toBeNull();
            expect(res.body.warnings).toEqual([
                'Phone number is not a usable mobile number, so WhatsApp will be skipped',
            ]);
        });

        it('updates a lead that already has the email, without erasing anything', async () => {
            await post({
                ...asha,
                phone: '9876543210',
                company: 'Acme',
            }).expect(201);
            const res = await post({
                ...asha,
                fullName: 'Asha R. Rao',
                domain: 'Backend',
            }).expect(200);

            expect(res.body.outcome).toBe('UPDATE');
            expect(res.body.lead).toMatchObject({
                fullName: 'Asha R. Rao',
                phone: '+919876543210',
                company: 'Acme',
                domain: 'Backend',
            });
            expect(db._leads).toHaveLength(1);
            expect(db._auditLogs.map((log) => log.action)).toEqual([
                'lead.create',
                'lead.update',
            ]);
        });

        it('leaves a lead that is in a run alone', async () => {
            const first = await post(asha).expect(201);
            db._enrollments.push({
                id: 1,
                leadId: first.body.lead.id,
                status: 'ACTIVE',
            });

            const res = await post({
                ...asha,
                fullName: 'Someone Else',
            }).expect(200);
            expect(res.body.outcome).toBe('IN_ACTIVE_RUN');
            expect(res.body.lead).toMatchObject({
                fullName: 'Asha Rao',
                activeRun: true,
            });
            expect(res.body.warnings[0]).toMatch(/nothing was changed/);
        });

        it('adds the lead but flags an address on the do-not-contact list', async () => {
            db._suppressions.push(
                { channel: 'EMAIL', address: 'asha@example.com' },
                { channel: 'WHATSAPP', address: '+919876543210' },
            );
            const res = await post({ ...asha, phone: '9876543210' }).expect(
                201,
            );
            expect(res.body.doNotContact).toEqual({
                email: true,
                whatsapp: true,
            });
            expect(res.body.warnings).toHaveLength(2);
        });

        it('explains every problem at once', async () => {
            const res = await post({ fullName: 'A', email: 'nope' }).expect(
                400,
            );
            expect(res.body).toMatchObject({
                code: 'VALIDATION_FAILED',
                errors: [
                    { path: 'fullName', message: 'Name is too short' },
                    { path: 'email', message: 'Email is not valid' },
                ],
            });
            expect(db._leads).toHaveLength(0);
        });

        it('refuses an unknown source, unknown fields and a missing source', async () => {
            const unknown = await post({ ...asha, sourceId: 999 }).expect(400);
            expect(unknown.body.errors).toEqual([
                { path: 'sourceId', message: 'Choose one of the lead sources' },
            ]);
            await post({ ...asha, nickname: 'x' }).expect(400);
            await agent
                .post(api('/leads'))
                .set('Origin', ORIGIN)
                .send(asha)
                .expect(400);
        });

        it('refuses a request from another origin', async () => {
            await agent
                .post(api('/leads'))
                .set('Origin', 'https://evil.example')
                .send({ sourceId, ...asha })
                .expect(403);
        });
    });

    describe('reading leads', () => {
        beforeEach(async () => {
            await post(asha);
            await post({
                fullName: 'Ravi Kumar',
                email: 'ravi@example.com',
                company: 'Globex',
            });
            await post({ fullName: 'Meera Iyer', email: 'meera@example.com' });
        });

        it('lists newest first, in pages', async () => {
            const res = await agent.get(api('/leads?pageSize=2')).expect(200);
            expect(res.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
            expect(
                res.body.items.map((l: { fullName: string }) => l.fullName),
            ).toEqual(['Meera Iyer', 'Ravi Kumar']);
            const second = await agent
                .get(api('/leads?pageSize=2&page=2'))
                .expect(200);
            expect(second.body.items).toHaveLength(1);
        });

        it('finds by name, email, phone or company, and by source', async () => {
            const byCompany = await agent
                .get(api('/leads?q=globex'))
                .expect(200);
            expect(
                byCompany.body.items.map((l: { email: string }) => l.email),
            ).toEqual(['ravi@example.com']);
            const none = await agent
                .get(api(`/leads?sourceId=${sourceId + 1}`))
                .expect(200);
            expect(none.body.total).toBe(0);
        });

        it('shows one lead, or says it does not exist', async () => {
            const list = await agent.get(api('/leads?q=asha')).expect(200);
            const id = list.body.items[0].id;
            const res = await agent.get(api(`/leads/${id}`)).expect(200);
            expect(res.body).toMatchObject({
                email: 'asha@example.com',
                activeRun: false,
            });
            await agent.get(api('/leads/9999')).expect(404);
            await agent.get(api('/leads/abc')).expect(400);
        });

        it('rejects unknown query parameters', async () => {
            await agent.get(api('/leads?sort=name')).expect(400);
        });
    });
});
