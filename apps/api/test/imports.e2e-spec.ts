import type { NestExpressApplication } from '@nestjs/platform-express';
import { IMPORT_LIMITS, JOBS } from '@app/contracts';
import { UserRole } from '@app/prisma';
import request from 'supertest';
import {
    api,
    buildApp,
    createFakeDatabase,
    fakeQueues,
    login,
    ORIGIN,
    seedStaff,
    type FakeDatabase,
} from './support/harness.js';

const WORKR_EXPORT = [
    'fullName,email,phoneNo,graduationYear,currentCtc,currentCompany,domain,leadCapturedAt',
    'Asha Rao,asha@example.com,9876543210,2022,10 LPA,Acme,Backend,2026-12-01',
    'Ravi Kumar,ravi@example.com,12345,2023,,,,2026-12-02',
    ',nobody@example.com,,,,,,2026-12-02',
].join('\n');

describe('CSV imports', () => {
    let app: NestExpressApplication;
    let db: FakeDatabase;
    let agent: Awaited<ReturnType<typeof login>>['agent'];
    let sourceId: number;

    beforeEach(async () => {
        db = createFakeDatabase();
        app = await buildApp(db);
        await seedStaff(db);
        ({ agent } = await login(app, 'admin@example.com'));
        sourceId = (
            await db.leadSource.create({
                data: {
                    name: 'WorkR',
                    footerText:
                        'You are receiving this because you signed up on WorkR.',
                },
                select: { id: true },
            })
        ).id;
    });
    afterEach(() => app.close());

    const upload = (
        content: string | Buffer,
        fileName = 'leads.csv',
        fields: Record<string, string> = { sourceId: String(sourceId) },
    ) => {
        let req = agent.post(api('/imports')).set('Origin', ORIGIN);
        for (const [key, value] of Object.entries(fields))
            req = req.field(key, value);
        return req.attach(
            'file',
            Buffer.isBuffer(content) ? content : Buffer.from(content),
            fileName,
        );
    };
    const uploaded = async (content = WORKR_EXPORT) =>
        (await upload(content).expect(201)).body;
    const post = (path: string, body: object = {}) =>
        agent.post(api(path)).set('Origin', ORIGIN).send(body);

    /** What the worker would leave behind once it has checked the file. */
    const markChecked = (id: number, rejected: number[] = [], summary = {}) => {
        const batch = db._importBatches.find((b) => b.id === id)!;
        for (const row of db._importRows.filter((r) => r.batchId === id)) {
            const bad = rejected.includes(row.rowNumber);
            row.outcome = bad ? 'REJECTED' : 'NEW';
            row.note = bad ? 'Name is missing' : null;
        }
        Object.assign(batch, {
            status: 'READY',
            summary: {
                total: 3,
                new: 2,
                update: 0,
                duplicate: 0,
                inActiveRun: 0,
                rejected: rejected.length,
                withoutPhone: 1,
                emailBlocked: 0,
                whatsappBlocked: 0,
                ...summary,
            },
        });
    };

    it('needs a signed-in user', async () => {
        const anonymous = request(app.getHttpServer());
        await anonymous.get(api('/imports')).expect(401);
        await anonymous.post(api('/imports')).expect(401);
    });

    describe('upload', () => {
        it('reads the file, recognises the WorkR export and keeps the rows for checking', async () => {
            const body = await uploaded();

            expect(body).toMatchObject({
                fileName: 'leads.csv',
                status: 'UPLOADED',
                source: { id: sourceId, name: 'WorkR' },
                uploadedBy: { fullName: 'Test Person' },
                rowCount: 3,
                summary: null,
                missingRequired: [],
            });
            expect(
                body.mapping.map((c: { target: string }) => c.target),
            ).toEqual([
                'fullName',
                'email',
                'phone',
                'graduationYear',
                'ctc',
                'company',
                'domain',
                'ignore',
            ]);
            expect(body.preview).toHaveLength(3);
            expect(body.preview[0]).toEqual({
                rowNumber: 2,
                raw: expect.objectContaining({
                    fullName: 'Asha Rao',
                    phoneNo: '9876543210',
                }),
            });
            expect(db._importRows).toHaveLength(3);
            expect(db._leads).toHaveLength(0);
            expect(fakeQueues.add).not.toHaveBeenCalled();
            expect(db._auditLogs[0]).toMatchObject({ action: 'import.upload' });
        });

        it('says which required columns it could not recognise', async () => {
            const body = await uploaded('Who,Where\nAsha,Pune\n');
            expect(body.missingRequired).toEqual([
                'fullName',
                'email',
                'phone',
            ]);
        });

        it('stores only the name of the file, not a path', async () => {
            const res = await upload(
                WORKR_EXPORT,
                '../../etc/leads.csv',
            ).expect(201);
            expect(res.body.fileName).toBe('leads.csv');
        });

        it('asks for a file and for a known source', async () => {
            await agent
                .post(api('/imports'))
                .set('Origin', ORIGIN)
                .field('sourceId', String(sourceId))
                .expect(400);
            const unknown = await upload(WORKR_EXPORT, 'leads.csv', {
                sourceId: '999',
            }).expect(400);
            expect(unknown.body.errors[0].path).toBe('sourceId');
            await upload(WORKR_EXPORT, 'leads.csv', {}).expect(400);
        });

        it('explains why a file cannot be read, and saves nothing', async () => {
            const excel = await upload(
                Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]),
                'leads.xlsx',
            ).expect(400);
            expect(excel.body).toMatchObject({ code: 'INVALID_CSV' });
            expect(excel.body.message).toMatch(/Excel file/);
            await upload('Name,Email\n').expect(400);
            expect(db._importBatches).toHaveLength(0);
        });

        it('refuses a file over the size limit', async () => {
            const big = Buffer.alloc(IMPORT_LIMITS.maxBytes + 1024, 'a');
            await upload(big).expect(413);
        });

        it('is open to operators', async () => {
            await seedStaff(db, {
                email: 'op@example.com',
                role: UserRole.OPERATOR,
            });
            ({ agent } = await login(app, 'op@example.com'));
            await upload(WORKR_EXPORT).expect(201);
        });
    });

    describe('checking', () => {
        it('queues the check with the chosen mapping', async () => {
            const { id, mapping } = await uploaded();
            const chosen = mapping.map(
                (c: { header: string; target: string }) =>
                    c.header === 'leadCapturedAt'
                        ? { ...c, target: 'extra' }
                        : c,
            );

            const res = await post(`/imports/${id}/validate`, {
                mapping: chosen,
            }).expect(202);

            expect(res.body.status).toBe('VALIDATING');
            expect(res.body.mapping).toEqual(chosen);
            expect(fakeQueues.add).toHaveBeenCalledWith(JOBS.validateImport, {
                batchId: id,
            });
            expect(db._auditLogs.map((l) => l.action)).toContain(
                'import.check',
            );
        });

        it('uses the mapping it already has when none is sent', async () => {
            const { id } = await uploaded();
            await post(`/imports/${id}/validate`).expect(202);
            expect(fakeQueues.add).toHaveBeenCalledTimes(1);
        });

        it('says what is wrong with a mapping, and queues nothing', async () => {
            const { id, mapping } = await uploaded();
            const broken = mapping
                .filter((c: { header: string }) => c.header !== 'phoneNo')
                .map((c: { header: string; target: string }) =>
                    c.header === 'email' ? { ...c, target: 'ignore' } : c,
                );
            const res = await post(`/imports/${id}/validate`, {
                mapping: broken,
            }).expect(400);
            expect(
                res.body.errors.map((e: { message: string }) => e.message),
            ).toEqual([
                '"phoneNo" has no mapping',
                'No column is mapped to Email',
                'No column is mapped to Phone',
            ]);
            expect(fakeQueues.add).not.toHaveBeenCalled();
            expect((await agent.get(api(`/imports/${id}`))).body.status).toBe(
                'UPLOADED',
            );
        });

        it('cannot be started twice while it is running', async () => {
            const { id } = await uploaded();
            await post(`/imports/${id}/validate`).expect(202);
            const again = await post(`/imports/${id}/validate`).expect(409);
            expect(again.body.message).toMatch(/being checked right now/);
            expect(fakeQueues.add).toHaveBeenCalledTimes(1);
        });

        it('can be repeated with another mapping once the counts are in', async () => {
            const { id } = await uploaded();
            markChecked(id);
            await post(`/imports/${id}/validate`).expect(202);
            expect(db._importBatches[0]).toMatchObject({
                status: 'VALIDATING',
            });
        });

        it('lets the person try again when the queue is down', async () => {
            const { id } = await uploaded();
            fakeQueues.add.mockRejectedValueOnce(new Error('Redis is down'));
            await post(`/imports/${id}/validate`).expect(503);
            expect(db._importBatches[0]).toMatchObject({ status: 'FAILED' });

            const retry = await post(`/imports/${id}/validate`).expect(202);
            expect(retry.body.status).toBe('VALIDATING');
        });

        it('says an import does not exist', async () => {
            await post('/imports/999/validate').expect(404);
        });
    });

    describe('confirming', () => {
        it('waits until the rows have been checked', async () => {
            const { id } = await uploaded();
            await post(`/imports/${id}/confirm`).expect(409);
            await post(`/imports/${id}/validate`).expect(202);
            const res = await post(`/imports/${id}/confirm`).expect(409);
            expect(res.body.message).toMatch(/being checked right now/);
        });

        it('hands the saving to the worker, in the name of whoever confirmed', async () => {
            const { id } = await uploaded();
            markChecked(id, [4]);
            fakeQueues.add.mockClear();

            const res = await post(`/imports/${id}/confirm`).expect(202);

            expect(res.body.status).toBe('CONFIRMING');
            expect(fakeQueues.add).toHaveBeenCalledWith(JOBS.confirmImport, {
                batchId: id,
                confirmedById: db._users[0].id,
            });
            expect(db._leads).toHaveLength(0);
            expect(db._auditLogs.map((l) => l.action)).toContain(
                'import.confirm',
            );
            await post(`/imports/${id}/confirm`).expect(409);
        });

        it('refuses when there is nothing to save', async () => {
            const { id } = await uploaded();
            markChecked(id, [2, 3, 4], { new: 0, update: 0, rejected: 3 });
            const res = await post(`/imports/${id}/confirm`).expect(400);
            expect(res.body.message).toMatch(/nothing to save/);
            expect(fakeQueues.add).not.toHaveBeenCalled();
        });
    });

    describe('reading', () => {
        it('shows where an upload stands, with its first rows', async () => {
            const { id } = await uploaded();
            const res = await agent.get(api(`/imports/${id}`)).expect(200);
            expect(res.body).toMatchObject({
                id,
                status: 'UPLOADED',
                rowCount: 3,
            });
            expect(res.body.preview).toHaveLength(3);
        });

        it('lists uploads newest first, without their rows', async () => {
            await uploaded();
            const { id } = await uploaded();
            const res = await agent.get(api('/imports')).expect(200);
            expect(res.body.total).toBe(2);
            expect(res.body.items[0].id).toBe(id);
            expect(res.body.items[0]).not.toHaveProperty('preview');
        });

        it('lists the rows with what became of each, and only those with a note when asked', async () => {
            const { id } = await uploaded();
            markChecked(id, [4]);

            const all = await agent.get(api(`/imports/${id}/rows`)).expect(200);
            expect(
                all.body.items.map((r: { rowNumber: number }) => r.rowNumber),
            ).toEqual([2, 3, 4]);
            const rejected = await agent
                .get(api(`/imports/${id}/rows?outcome=REJECTED`))
                .expect(200);
            expect(rejected.body.items).toEqual([
                expect.objectContaining({
                    rowNumber: 4,
                    outcome: 'REJECTED',
                    note: 'Name is missing',
                }),
            ]);
            const noted = await agent
                .get(api(`/imports/${id}/rows?withNotes=true`))
                .expect(200);
            expect(noted.body.total).toBe(1);
        });

        it('says an import does not exist', async () => {
            await agent.get(api('/imports/999')).expect(404);
            await agent.get(api('/imports/999/rows')).expect(404);
        });
    });

    describe('error file', () => {
        it('is not there before the rows are checked', async () => {
            const { id } = await uploaded();
            await agent.get(api(`/imports/${id}/errors.csv`)).expect(409);
        });

        it("lists the rejected rows with the reason, in the order of the person's own columns", async () => {
            const { id } = await uploaded();
            markChecked(id, [4]);

            const res = await agent
                .get(api(`/imports/${id}/errors.csv`))
                .expect(200);

            expect(res.headers['content-type']).toMatch(
                /^text\/csv; charset=utf-8/,
            );
            expect(res.headers['content-disposition']).toBe(
                'attachment; filename="leads-errors.csv"',
            );
            expect(res.headers['cache-control']).toBe('no-store');
            expect(res.text).toBe(
                '﻿Row,Problem,fullName,email,phoneNo,graduationYear,currentCtc,currentCompany,domain,leadCapturedAt\r\n' +
                    '4,Name is missing,,nobody@example.com,,,,,,2026-12-02\r\n',
            );
        });

        it('cannot be turned into a formula', async () => {
            const { id } = await uploaded(
                'Name,Email\n"=HYPERLINK(""http://evil"")",a@example.com\n',
            );
            markChecked(id, [2]);
            const res = await agent
                .get(api(`/imports/${id}/errors.csv`))
                .expect(200);
            expect(res.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
        });

        it('names the download after the file without trusting its name', async () => {
            const { id } = await upload(
                WORKR_EXPORT,
                'My "leads"; list.csv',
            ).then((r) => r.body);
            markChecked(id, [4]);
            const res = await agent
                .get(api(`/imports/${id}/errors.csv`))
                .expect(200);
            expect(res.headers['content-disposition']).toBe(
                'attachment; filename="My_leads_list-errors.csv"',
            );
        });
    });
});
