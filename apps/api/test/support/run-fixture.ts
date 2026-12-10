import { DatabaseService } from '@app/database';
import { Channel, ImportRowOutcome, ImportStatus, UserRole } from '@app/prisma';
import { seedStaff, type FakeDatabase } from './harness.js';

const STEPS = [
    { day: 0, channel: Channel.EMAIL, key: 'day0-email' },
    { day: 0, channel: Channel.WHATSAPP, key: 'day0-wa' },
    { day: 1, channel: Channel.EMAIL, key: 'day1-email' },
    { day: 3, channel: Channel.EMAIL, key: 'day3-email' },
] as const;

/**
 * A sequence, a sender profile, a lead source, two staff users and some leads in a real database, all named
 * with a tag that is unique to the run and removed afterwards.
 */
export async function createRunFixture(db: DatabaseService) {
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = (name: string) => `${name}.${tag}@example.com`;
    // The harness's helper only needs create(); the real database has it too.
    const staff = db as unknown as FakeDatabase;

    const admin = await seedStaff(staff, {
        email: email('admin'),
        role: UserRole.ADMIN,
    });
    const operator = await seedStaff(staff, {
        email: email('operator'),
        role: UserRole.OPERATOR,
    });
    const source = await db.leadSource.create({
        data: {
            name: `Run source ${tag}`,
            footerText: 'You asked to hear from us.',
        },
    });
    const profile = await db.senderProfile.create({
        data: {
            name: `Run sender ${tag}`,
            fromName: 'InterviewCall',
            fromEmail: 'nurture@example.com',
        },
    });
    const templateIds = new Map<string, number>();
    for (const step of STEPS) {
        const isEmail = step.channel === Channel.EMAIL;
        const template = await db.template.create({
            data: {
                key: `${step.key}-${tag}`,
                channel: step.channel,
                ...(isEmail
                    ? {
                          subject: 'Hi {{firstName}}',
                          html: '<p>{{firstName}} <a href="{{readinessLink}}">go</a> {{footerText}} {{senderFooter}} {{unsubscribeUrl}}</p>',
                          text: '{{firstName}} {{readinessLink}}',
                      }
                    : {
                          campaignName: `Campaign-${step.key}`,
                          campaignParams: ['firstName'],
                      }),
            },
        });
        templateIds.set(step.key, template.id);
    }
    const sequence = await db.sequence.create({
        data: {
            key: `run-${tag}`,
            name: `Run sequence ${tag}`,
            linkUrl: 'https://example.com/check',
            steps: {
                create: STEPS.map((step) => ({
                    day: step.day,
                    channel: step.channel,
                    templateId: templateIds.get(step.key)!,
                    utmContent: step.key,
                })),
            },
        },
    });

    let count = 0;
    const leadIds: number[] = [];
    async function lead(name: string, phone: string | null = '+917044610338') {
        count += 1;
        const row = await db.lead.create({
            data: {
                fullName: `${name} Tester`,
                email: email(`${name.toLowerCase()}${count}`),
                phone,
                sourceId: source.id,
            },
        });
        leadIds.push(row.id);
        return row;
    }

    /** An upload that has been saved, with these leads as its rows. */
    async function confirmedBatch(
        leads: { id: number }[],
        status: ImportStatus = ImportStatus.CONFIRMED,
    ) {
        const batch = await db.importBatch.create({
            data: {
                fileName: `leads-${tag}.csv`,
                sourceId: source.id,
                uploadedById: admin.id,
                status,
            },
        });
        await db.importRow.createMany({
            data: leads.map((row, index) => ({
                batchId: batch.id,
                rowNumber: index + 1,
                raw: {},
                outcome: ImportRowOutcome.NEW,
                leadId: row.id,
            })),
        });
        return batch;
    }

    async function cleanup() {
        await db.run.deleteMany({ where: { sequenceId: sequence.id } });
        await db.importBatch.deleteMany({ where: { sourceId: source.id } });
        await db.suppression.deleteMany({
            where: { address: { contains: tag } },
        });
        await db.lead.deleteMany({ where: { sourceId: source.id } });
        await db.sequence.deleteMany({ where: { id: sequence.id } });
        await db.template.deleteMany({
            where: { key: { endsWith: `-${tag}` } },
        });
        await db.senderProfile.deleteMany({ where: { id: profile.id } });
        await db.leadSource.deleteMany({ where: { id: source.id } });
        await db.auditLog.deleteMany({
            where: { userId: { in: [admin.id, operator.id] } },
        });
        await db.session.deleteMany({
            where: { userId: { in: [admin.id, operator.id] } },
        });
        await db.user.deleteMany({
            where: { id: { in: [admin.id, operator.id] } },
        });
    }

    return {
        tag,
        email,
        admin,
        operator,
        source,
        profile,
        sequence,
        templateIds,
        lead,
        confirmedBatch,
        cleanup,
        leadIds,
    };
}

export type RunFixture = Awaited<ReturnType<typeof createRunFixture>>;
