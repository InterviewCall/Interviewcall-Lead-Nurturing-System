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
    const asha = {
        fullName: 'Asha Rao',
        email: 'asha@example.com',
        phone: '9876543210',
    };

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

        it('lets an admin rename one, change its footer and switch it off', async () => {
            const patch = (id: number, body: Record<string, unknown>) =>
                agent
                    .patch(api(`/lead-sources/${id}`))
                    .set('Origin', ORIGIN)
                    .send(body);

            const renamed = await patch(sourceId, {
                name: 'WorkR signups',
            }).expect(200);
            expect(renamed.body).toMatchObject({
                id: sourceId,
                name: 'WorkR signups',
                active: true,
                footerText:
                    'You are receiving this because you signed up on WorkR.',
            });

            const off = await patch(sourceId, {
                footerText: 'You asked us for this on WorkR.',
                active: false,
            }).expect(200);
            expect(off.body).toMatchObject({
                name: 'WorkR signups',
                footerText: 'You asked us for this on WorkR.',
                active: false,
            });
            expect(db._auditLogs.map((log) => log.action)).toEqual([
                'lead_source.update',
                'lead_source.update',
            ]);
            expect(db._auditLogs[1]!.detail).toEqual({
                fields: ['footerText', 'active'],
            });

            // A source that is off cannot take new leads.
            await post(asha).expect(400);
        });

        it('refuses a name that is taken, an empty change, unknown fields and an unknown source', async () => {
            const other = await agent
                .post(api('/lead-sources'))
                .set('Origin', ORIGIN)
                .send({
                    name: 'LinkedIn comments',
                    footerText: 'You asked for this job link on LinkedIn.',
                })
                .expect(201);
            const patch = (id: number, body: Record<string, unknown>) =>
                agent
                    .patch(api(`/lead-sources/${id}`))
                    .set('Origin', ORIGIN)
                    .send(body);

            await patch(other.body.id, { name: 'WorkR' }).expect(409);
            await patch(other.body.id, {}).expect(400);
            await patch(other.body.id, { id: 5 }).expect(400);
            await patch(other.body.id, { footerText: 'short' }).expect(400);
            await patch(9999, { name: 'Nobody' }).expect(404);
            // Keeping its own name is not a clash.
            await patch(other.body.id, { name: 'LinkedIn comments' }).expect(
                200,
            );
        });

        it('does not let an operator change one', async () => {
            await seedStaff(db, {
                email: 'op@example.com',
                role: UserRole.OPERATOR,
            });
            const { agent: operator } = await login(app, 'op@example.com');
            await operator
                .patch(api(`/lead-sources/${sourceId}`))
                .set('Origin', ORIGIN)
                .send({ active: false })
                .expect(403);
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

        it('refuses a lead without a phone number, or with one that cannot be used', async () => {
            const missing = await post({
                fullName: 'Asha Rao',
                email: 'asha@example.com',
            }).expect(400);
            expect(missing.body.errors).toEqual([
                { path: 'phone', message: 'Phone number is missing' },
            ]);
            for (const phone of ['', null, '12345']) {
                const res = await post({ ...asha, phone }).expect(400);
                expect(res.body.errors).toHaveLength(1);
                expect(res.body.errors[0].path).toBe('phone');
            }
            expect(db._leads).toHaveLength(0);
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
                    { path: 'phone', message: 'Phone number is missing' },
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

    describe('PATCH /leads/:id', () => {
        const patch = (id: number, body: Record<string, unknown>) =>
            agent
                .patch(api(`/leads/${id}`))
                .set('Origin', ORIGIN)
                .send(body);
        let id: number;

        beforeEach(async () => {
            const created = await post({
                ...asha,
                phone: '9876543210',
                company: 'Acme',
                domain: 'Backend',
            }).expect(201);
            id = created.body.lead.id;
            db._auditLogs.length = 0;
        });

        it('changes only the fields sent, and keeps a record without the values', async () => {
            const res = await patch(id, { fullName: 'Asha R. Rao' }).expect(
                200,
            );
            expect(res.body.changed).toEqual(['fullName']);
            expect(res.body.lead).toMatchObject({
                fullName: 'Asha R. Rao',
                email: 'asha@example.com',
                phone: '+919876543210',
                company: 'Acme',
                domain: 'Backend',
            });
            expect(db._auditLogs).toHaveLength(1);
            expect(db._auditLogs[0]).toMatchObject({
                action: 'lead.edit',
                entity: 'lead',
                entityId: String(id),
                detail: { fields: ['fullName'] },
            });
        });

        it('cleans what it is given the way a new lead is cleaned', async () => {
            const res = await patch(id, {
                email: '  Asha.Rao@Example.COM ',
                phone: '98765 43211',
                graduationYear: '2024',
            }).expect(200);
            expect(res.body.lead).toMatchObject({
                email: 'asha.rao@example.com',
                phone: '+919876543211',
                graduationYear: 2024,
            });
            expect(res.body.changed).toEqual([
                'email',
                'phone',
                'graduationYear',
            ]);
        });

        it('clears an optional field with null or a blank, but never name, email or phone', async () => {
            const res = await patch(id, { company: null, domain: '' }).expect(
                200,
            );
            expect(res.body.lead).toMatchObject({
                company: null,
                domain: null,
                phone: '+919876543210',
            });
            for (const phone of [null, '', '   ']) {
                const refused = await patch(id, { phone }).expect(400);
                expect(refused.body.errors).toEqual([
                    {
                        path: 'phone',
                        message:
                            'A phone number is required, so it cannot be removed',
                    },
                ]);
            }
            await patch(id, { fullName: '' }).expect(400);
            await patch(id, { email: '' }).expect(400);
            await patch(id, { email: null }).expect(400);
        });

        it('refuses a value it cannot use instead of erasing what was there', async () => {
            const phone = await patch(id, { phone: '12345' }).expect(400);
            expect(phone.body.errors).toEqual([
                { path: 'phone', message: 'Not a usable mobile number' },
            ]);
            const company = await patch(id, {
                company: 'x'.repeat(200),
            }).expect(400);
            expect(company.body.errors[0].path).toBe('company');
            const year = await patch(id, { graduationYear: 1850 }).expect(400);
            expect(year.body.errors[0].path).toBe('graduationYear');
            const email = await patch(id, { email: 'not an email' }).expect(
                400,
            );
            expect(email.body.errors[0]).toMatchObject({ path: 'email' });

            const lead = await agent.get(api(`/leads/${id}`)).expect(200);
            expect(lead.body).toMatchObject({
                phone: '+919876543210',
                company: 'Acme',
                graduationYear: null,
            });
            expect(db._auditLogs).toHaveLength(0);
        });

        it('says when nothing changed, and keeps no record', async () => {
            const res = await patch(id, {
                fullName: 'Asha Rao',
                phone: '+91 98765 43210',
            }).expect(200);
            expect(res.body.changed).toEqual([]);
            expect(db._auditLogs).toHaveLength(0);
        });

        it('refuses an email that another lead has', async () => {
            await post({
                fullName: 'Ravi Kumar',
                email: 'ravi@example.com',
                phone: '9876543211',
            }).expect(201);
            const res = await patch(id, { email: 'RAVI@example.com' }).expect(
                409,
            );
            expect(res.body.message).toMatch(/Another lead already has/);
            expect(db._leads.find((lead) => lead.id === id)!.email).toBe(
                'asha@example.com',
            );
        });

        it('moves a lead to another active source, but not an unknown or switched-off one', async () => {
            const other = await agent
                .post(api('/lead-sources'))
                .set('Origin', ORIGIN)
                .send({
                    name: 'LinkedIn comments',
                    footerText: 'You asked for this job link on LinkedIn.',
                })
                .expect(201);
            const moved = await patch(id, { sourceId: other.body.id }).expect(
                200,
            );
            expect(moved.body.lead.source).toEqual({
                id: other.body.id,
                name: 'LinkedIn comments',
            });
            await patch(id, { sourceId: 9999 }).expect(400);
            await agent
                .patch(api(`/lead-sources/${sourceId}`))
                .set('Origin', ORIGIN)
                .send({ active: false })
                .expect(200);
            await patch(id, { sourceId }).expect(400);
        });

        it('edits a lead that is in a run, and says what it means for what is still to be sent', async () => {
            db._enrollments.push({ id: 1, leadId: id, status: 'ACTIVE' });
            const res = await patch(id, {
                email: 'asha.new@example.com',
            }).expect(200);
            expect(res.body.lead.activeRun).toBe(true);
            expect(res.body.warnings).toEqual([
                'This lead is in a run that is still going: emails not yet sent will go to the new address',
            ]);
            await patch(id, { phone: null }).expect(400);
        });

        it('flags an address that is on the do-not-contact list', async () => {
            db._suppressions.push({
                channel: 'EMAIL',
                address: 'blocked@example.com',
            });
            const res = await patch(id, {
                email: 'blocked@example.com',
            }).expect(200);
            expect(res.body.doNotContact).toEqual({
                email: true,
                whatsapp: false,
            });
            expect(res.body.warnings).toContain(
                'This email is on the do-not-contact list; no emails will be sent',
            );
        });

        it('refuses an empty change, unknown fields, an unknown lead and a bad id', async () => {
            await patch(id, {}).expect(400);
            await patch(id, { extra: { a: 'b' } }).expect(400);
            await patch(id, { id: 7 }).expect(400);
            await patch(9999, { fullName: 'Nobody' }).expect(404);
            await patch(Number.NaN, { fullName: 'Nobody' }).expect(400);
        });

        it('refuses a request from another origin', async () => {
            await agent
                .patch(api(`/leads/${id}`))
                .set('Origin', 'https://evil.example')
                .send({ fullName: 'Asha R. Rao' })
                .expect(403);
        });
    });

    describe('DELETE /leads/:id', () => {
        it('is for admins only, and says when the lead does not exist', async () => {
            await seedStaff(db, {
                email: 'op@example.com',
                role: UserRole.OPERATOR,
            });
            const { agent: operator } = await login(app, 'op@example.com');
            await operator
                .delete(api('/leads/1'))
                .set('Origin', ORIGIN)
                .expect(403);
            await agent
                .delete(api('/leads/9999'))
                .set('Origin', ORIGIN)
                .expect(404);
            await agent
                .delete(api('/leads/abc'))
                .set('Origin', ORIGIN)
                .expect(400);
        });
    });

    describe('reading leads', () => {
        beforeEach(async () => {
            await post(asha);
            await post({
                fullName: 'Ravi Kumar',
                email: 'ravi@example.com',
                phone: '9876543211',
                company: 'Globex',
            });
            await post({
                fullName: 'Meera Iyer',
                email: 'meera@example.com',
                phone: '9876543212',
            });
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
