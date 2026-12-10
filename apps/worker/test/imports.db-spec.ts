import 'reflect-metadata';
import { suggestMapping } from '@app/common';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    ImportStatus,
    UserRole,
    UserStatus,
} from '@app/prisma';
import { ImportCheckService } from '../src/imports/import-check.service.js';
import { ImportSaveService } from '../src/imports/import-save.service.js';
import { ImportRepository } from '../src/imports/import.repository.js';

/**
 * The worker's import work against a real MySQL: the queries, the transactions and the unique keys,
 * which the in-memory stand-in used by the API tests cannot vouch for.
 * Everything it creates is named with a tag that is unique to the run, and removed afterwards.
 */
describe.skipIf(!process.env.DATABASE_URL)(
    'import check and save (MySQL)',
    () => {
        const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const email = (name: string) => `${name}.${tag}@example.com`;

        let db: DatabaseService;
        let check: ImportCheckService;
        let save: ImportSaveService;
        let userId: number;
        let sourceId: number;
        let otherSourceId: number;
        const batchIds: number[] = [];
        const created = {
            runs: [] as number[],
            sequences: [] as number[],
            profiles: [] as number[],
        };

        beforeAll(async () => {
            db = new DatabaseService();
            await db.onModuleInit();
            const repository = new ImportRepository(db);
            check = new ImportCheckService(repository);
            save = new ImportSaveService(repository);

            userId = (
                await db.user.create({
                    data: {
                        fullName: 'Import Test',
                        email: email('importtest'),
                        phone: '+919999999999',
                        passwordHash: 'not-a-real-hash',
                        role: UserRole.OPERATOR,
                        status: UserStatus.ACTIVE,
                    },
                })
            ).id;
            sourceId = (
                await db.leadSource.create({
                    data: {
                        name: `Test source ${tag}`,
                        footerText: 'You asked to hear from us.',
                    },
                })
            ).id;
            otherSourceId = (
                await db.leadSource.create({
                    data: {
                        name: `Other source ${tag}`,
                        footerText: 'You asked to hear from us.',
                    },
                })
            ).id;
        });

        afterAll(async () => {
            const leads = await db.lead.findMany({
                where: { email: { endsWith: `.${tag}@example.com` } },
                select: { id: true },
            });
            const leadIds = leads.map((lead) => lead.id);
            await db.enrollment.deleteMany({
                where: { leadId: { in: leadIds } },
            });
            await db.run.deleteMany({ where: { id: { in: created.runs } } });
            await db.sequence.deleteMany({
                where: { id: { in: created.sequences } },
            });
            await db.senderProfile.deleteMany({
                where: { id: { in: created.profiles } },
            });
            await db.importBatch.deleteMany({
                where: { id: { in: batchIds } },
            });
            await db.lead.deleteMany({ where: { id: { in: leadIds } } });
            await db.suppression.deleteMany({
                where: { address: { contains: tag } },
            });
            await db.suppression.deleteMany({
                where: { address: { in: ['+919876500001'] }, note: tag },
            });
            await db.auditLog.deleteMany({ where: { userId } });
            await db.leadSource.deleteMany({
                where: { id: { in: [sourceId, otherSourceId] } },
            });
            await db.user.delete({ where: { id: userId } });
            await db.onModuleDestroy();
        });

        /** An upload as the API leaves it, waiting for the worker. */
        async function upload(
            headers: string[],
            rows: string[][],
            status: ImportStatus = ImportStatus.VALIDATING,
        ) {
            const mapping = suggestMapping(headers).map((column) =>
                column.header === 'Notes'
                    ? { ...column, target: 'extra' as const }
                    : column,
            );
            const batch = await db.importBatch.create({
                data: {
                    fileName: 'test.csv',
                    sourceId,
                    uploadedById: userId,
                    mapping,
                    status,
                },
            });
            batchIds.push(batch.id);
            await db.importRow.createMany({
                data: rows.map((cells, index) => ({
                    batchId: batch.id,
                    rowNumber: index + 2,
                    raw: Object.fromEntries(
                        headers.map((header, i) => [header, cells[i] ?? '']),
                    ),
                })),
            });
            return batch.id;
        }

        const rowsOf = (batchId: number) =>
            db.importRow.findMany({
                where: { batchId },
                orderBy: { rowNumber: 'asc' },
            });
        const batchOf = (batchId: number) =>
            db.importBatch.findUniqueOrThrow({ where: { id: batchId } });
        const confirm = (batchId: number) =>
            db.importBatch.update({
                where: { id: batchId },
                data: { status: ImportStatus.CONFIRMING },
            });

        const HEADERS = [
            'fullName',
            'email',
            'phoneNo',
            'currentCompany',
            'Notes',
        ];

        describe('a mixed file', () => {
            let batchId: number;

            beforeAll(async () => {
                // A lead that exists and is free, one that exists and is in a run, and two blocked addresses.
                await db.lead.create({
                    data: {
                        fullName: 'Old Name',
                        email: email('old'),
                        sourceId: otherSourceId,
                        ctc: '8 LPA',
                    },
                });
                const busy = await db.lead.create({
                    data: {
                        fullName: 'Busy Existing',
                        email: email('busy'),
                        sourceId: otherSourceId,
                    },
                });
                const sequence = await db.sequence.create({
                    data: {
                        key: `test-${tag}`,
                        name: 'Test',
                        linkUrl: 'https://example.com/',
                    },
                });
                const profile = await db.senderProfile.create({
                    data: {
                        name: `Test ${tag}`,
                        fromName: 'Test',
                        fromEmail: 'test@example.com',
                    },
                });
                const run = await db.run.create({
                    data: {
                        name: 'Test run',
                        sequenceId: sequence.id,
                        senderProfileId: profile.id,
                        createdById: userId,
                        startAt: new Date(),
                    },
                });
                created.sequences.push(sequence.id);
                created.profiles.push(profile.id);
                created.runs.push(run.id);
                await db.enrollment.create({
                    data: {
                        runId: run.id,
                        leadId: busy.id,
                        sequenceId: sequence.id,
                        status: EnrollmentStatus.ACTIVE,
                        activeKey: `test-${tag}:${busy.id}`,
                    },
                });
                await db.suppression.create({
                    data: {
                        channel: Channel.EMAIL,
                        address: email('blocked'),
                        reason: 'UNSUBSCRIBED',
                    },
                });
                await db.suppression.create({
                    data: {
                        channel: Channel.WHATSAPP,
                        address: '+919876500001',
                        reason: 'MANUAL',
                        note: tag,
                    },
                });

                batchId = await upload(HEADERS, [
                    ['Asha Rao', email('asha'), '9876543210', 'Acme', 'hot'], // 2: new
                    ['Ravi Kumar', email('ravi'), '12345', '', ''], // 3: phone cannot be used
                    ['', email('nobody'), '9876543212', '', ''], // 4: no name
                    ['Asha R', email('ASHA'), '9876543213', 'Globex', 'cold'], // 5: same person as row 2
                    ['Old Name', email('old'), '9876543211', 'NewCo', ''], // 6: update
                    ['Busy Person', email('busy'), '9876543214', '', ''], // 7: in a run
                    ['Blocked One', email('blocked'), '9876500001', '', ''], // 8: new but blocked
                    ['Bad Email', 'not-an-email', '9876543215', '', ''], // 9: bad email
                ]);
            });

            it('checks every row and saves no lead', async () => {
                await check.run(batchId);

                const batch = await batchOf(batchId);
                expect(batch.status).toBe(ImportStatus.READY);
                expect(batch.summary).toEqual({
                    total: 8,
                    new: 2,
                    update: 1,
                    duplicate: 1,
                    inActiveRun: 1,
                    rejected: 3,
                    withoutPhone: 0,
                    emailBlocked: 1,
                    whatsappBlocked: 1,
                });

                const rows = await rowsOf(batchId);
                expect(rows.map((row) => row.outcome)).toEqual([
                    'NEW',
                    'REJECTED',
                    'REJECTED',
                    'DUPLICATE',
                    'UPDATE',
                    'IN_ACTIVE_RUN',
                    'NEW',
                    'REJECTED',
                ]);
                expect(rows[1]!.note).toBe(
                    'Phone number is not a usable mobile number',
                );
                expect(rows[2]!.note).toBe('Name is missing');
                expect(rows[3]!.note).toBe(
                    'Same email as row 2; merged into that lead',
                );
                expect(rows[5]!.note).toMatch(/not enrolled again/);
                expect(rows[6]!.note).toMatch(
                    /Email is on the do-not-contact list/,
                );
                expect(rows[6]!.note).toMatch(
                    /Phone is on the do-not-contact list/,
                );
                expect(rows[7]!.note).toBe('Email is not valid');
                expect(rows.every((row) => row.leadId === null)).toBe(true);
                expect(
                    await db.lead.count({
                        where: {
                            email: { in: [email('asha'), email('ravi')] },
                        },
                    }),
                ).toBe(0);
            });

            it('can be checked again and gives the same answer', async () => {
                const before = (await batchOf(batchId)).summary;
                await db.importBatch.update({
                    where: { id: batchId },
                    data: { status: ImportStatus.VALIDATING },
                });
                await check.run(batchId);
                expect((await batchOf(batchId)).summary).toEqual(before);
            });

            it('does not check an import that is not waiting to be checked', async () => {
                await check.run(batchId); // it is READY now
                expect((await batchOf(batchId)).status).toBe(
                    ImportStatus.READY,
                );
            });

            it('saves the leads once confirmed', async () => {
                await confirm(batchId);
                await save.run(batchId, userId);

                const batch = await batchOf(batchId);
                expect(batch.status).toBe(ImportStatus.CONFIRMED);
                expect(batch.confirmedAt).not.toBeNull();
                expect(batch.summary).toMatchObject({
                    total: 8,
                    new: 2,
                    update: 1,
                    duplicate: 1,
                    inActiveRun: 1,
                    rejected: 3,
                    withoutPhone: 0,
                    emailBlocked: 1,
                    whatsappBlocked: 1,
                });

                // One lead for the person who was in the file twice; the first row wins, the second fills blanks.
                const asha = await db.lead.findUniqueOrThrow({
                    where: { email: email('asha') },
                });
                expect(asha).toMatchObject({
                    fullName: 'Asha Rao',
                    phone: '+919876543210',
                    company: 'Acme',
                    sourceId,
                    extra: { Notes: 'hot' },
                });
                // A phone that cannot be used is refused, so that lead is not saved.
                expect(
                    await db.lead.findUnique({
                        where: { email: email('ravi') },
                    }),
                ).toBeNull();
                await db.lead.findUniqueOrThrow({
                    where: { email: email('blocked') },
                });

                // A lead we had is updated and keeps its source and what the file did not mention.
                expect(
                    await db.lead.findUniqueOrThrow({
                        where: { email: email('old') },
                    }),
                ).toMatchObject({
                    fullName: 'Old Name',
                    phone: '+919876543211',
                    company: 'NewCo',
                    ctc: '8 LPA',
                    sourceId: otherSourceId,
                });
                // A lead in a run is untouched.
                expect(
                    await db.lead.findUniqueOrThrow({
                        where: { email: email('busy') },
                    }),
                ).toMatchObject({
                    fullName: 'Busy Existing',
                    phone: null,
                });

                expect(
                    await db.lead.count({
                        where: {
                            email: {
                                endsWith: `.${tag}@example.com`,
                                startsWith: 'a',
                            },
                        },
                    }),
                ).toBe(1);

                const rows = await rowsOf(batchId);
                const leadOf = (n: number) => rows[n - 2]!.leadId;
                expect(leadOf(2)).toBe(asha.id);
                expect(leadOf(5)).toBe(asha.id);
                expect(leadOf(4)).toBeNull();
                expect(leadOf(9)).toBeNull();
                expect(rows.map((row) => row.outcome)).toEqual([
                    'NEW',
                    'REJECTED',
                    'REJECTED',
                    'DUPLICATE',
                    'UPDATE',
                    'IN_ACTIVE_RUN',
                    'NEW',
                    'REJECTED',
                ]);

                const audit = await db.auditLog.findFirst({
                    where: { userId, action: 'import.saved' },
                });
                expect(audit?.entityId).toBe(String(batchId));
            });

            it('does nothing the second time it is told to save', async () => {
                const leadsBefore = await db.lead.count({
                    where: { email: { endsWith: `.${tag}@example.com` } },
                });
                const summaryBefore = (await batchOf(batchId)).summary;
                await confirm(batchId);
                await save.run(batchId, userId);
                expect(
                    await db.lead.count({
                        where: { email: { endsWith: `.${tag}@example.com` } },
                    }),
                ).toBe(leadsBefore);
                expect((await batchOf(batchId)).summary).toEqual(summaryBefore);
                expect((await batchOf(batchId)).status).toBe(
                    ImportStatus.CONFIRMED,
                );
            });

            it('does not save an import that was not confirmed', async () => {
                await db.importBatch.update({
                    where: { id: batchId },
                    data: { status: ImportStatus.READY },
                });
                await save.run(batchId, userId);
                expect((await batchOf(batchId)).status).toBe(
                    ImportStatus.READY,
                );
            });
        });

        it('notices when the lead list changed between the check and the save', async () => {
            const batchId = await upload(
                ['fullName', 'email', 'phoneNo'],
                [
                    ['Late Lead', email('late'), '9876543301'],
                    ['Other Lead', email('other'), '9876543302'],
                ],
            );
            await check.run(batchId);
            expect((await batchOf(batchId)).summary).toMatchObject({
                new: 2,
                update: 0,
            });

            // Someone adds the first of them by hand before the upload is confirmed.
            await db.lead.create({
                data: {
                    fullName: 'Late Lead',
                    email: email('late'),
                    phone: '+919876543301',
                    sourceId: otherSourceId,
                },
            });
            await confirm(batchId);
            await save.run(batchId, userId);

            const rows = await rowsOf(batchId);
            expect(rows[0]).toMatchObject({ outcome: 'UPDATE' });
            expect(rows[0]!.note).toMatch(/changed after the check/);
            expect(rows[1]).toMatchObject({ outcome: 'NEW' });
            expect((await batchOf(batchId)).summary).toMatchObject({
                new: 1,
                update: 1,
            });
            expect(
                await db.lead.count({ where: { email: email('late') } }),
            ).toBe(1);
        });

        it('picks up where it stopped when saving was cut short', async () => {
            const batchId = await upload(
                ['fullName', 'email', 'phoneNo'],
                [
                    ['First Person', email('first'), '9876543303'],
                    ['Second Person', email('second'), '9876543304'],
                ],
            );
            await check.run(batchId);
            // As if a crash left the first person saved, with the batch still CONFIRMING.
            const first = await db.lead.create({
                data: {
                    fullName: 'First Person',
                    email: email('first'),
                    phone: '+919876543303',
                    sourceId,
                },
            });
            const [row] = await rowsOf(batchId);
            await db.importRow.update({
                where: { id: row!.id },
                data: { leadId: first.id },
            });

            await confirm(batchId);
            await save.run(batchId, userId);

            const rows = await rowsOf(batchId);
            expect(rows.map((r) => r.outcome)).toEqual(['NEW', 'NEW']);
            expect(rows.every((r) => r.leadId !== null)).toBe(true);
            expect(
                await db.lead.count({
                    where: { email: { in: [email('first'), email('second')] } },
                }),
            ).toBe(2);
            expect((await batchOf(batchId)).summary).toMatchObject({ new: 2 });
        });

        it('handles a file at the size most uploads will be', async () => {
            const rows = Array.from({ length: 2_000 }, (_, i) => [
                `Person ${i}`,
                email(`bulk${i}`),
                `9${String(100000000 + i).padStart(9, '0')}`,
                'Acme',
                '',
            ]);
            const batchId = await upload(HEADERS, rows);

            const started = Date.now();
            await check.run(batchId);
            const checked = Date.now();
            expect((await batchOf(batchId)).summary).toMatchObject({
                total: 2000,
                new: 2000,
            });

            await confirm(batchId);
            await save.run(batchId, userId);
            const saved = Date.now();

            expect((await batchOf(batchId)).status).toBe(
                ImportStatus.CONFIRMED,
            );
            expect(
                await db.lead.count({
                    where: { email: { startsWith: 'bulk' } },
                }),
            ).toBe(2000);
            console.info(
                `2,000 rows: checked in ${checked - started} ms, saved in ${saved - checked} ms`,
            );
        });
    },
);
