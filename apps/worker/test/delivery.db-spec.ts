import 'reflect-metadata';
import type { ProviderEventJob } from '@app/contracts';
import { DatabaseService } from '@app/database';
import {
    Channel,
    EnrollmentStatus,
    MessageStatus,
    StopReason,
    SuppressionReason,
} from '@app/prisma';
import {
    MessageNotSentYetError,
    ProviderEventService,
} from '../src/delivery/provider-event.service.js';
import {
    createEngineFixture,
    type EngineFixture,
} from './support/engine-fixture.js';

const T0 = new Date('2026-12-09T03:30:00Z');
const at = (minutes: number) =>
    new Date(T0.getTime() + minutes * 60_000).toISOString();

describe.skipIf(!process.env.DATABASE_URL)(
    'delivery tracking (MySQL)',
    () => {
        let db: DatabaseService;
        let f: EngineFixture;
        let service: ProviderEventService;
        let counter = 0;

        beforeAll(async () => {
            db = new DatabaseService();
            await db.onModuleInit();
            f = await createEngineFixture(db);
            service = new ProviderEventService(db);
        });

        afterAll(async () => {
            await f.cleanup();
            await db.onModuleDestroy?.();
        });

        /** A lead in a run, with the messages scheduled, and the Day 0 email already marked as sent. */
        async function sentLead(name: string, phone: string | null = '+917044610338') {
            const lead = await f.lead(name, phone);
            const run = await f.run({ leads: [lead], startAt: T0 });
            const rows = await f.messages(run.id);
            const find = (day: number, channel: Channel) =>
                rows.find((m) => m.day === day && m.channel === channel)!;
            const email0 = find(0, Channel.EMAIL);
            await db.message.update({
                where: { id: email0.id },
                data: {
                    status: MessageStatus.SENT,
                    providerMessageId: `ses-${email0.id}`,
                    sentAt: T0,
                },
            });
            const wa0 = rows.find((m) => m.channel === Channel.WHATSAPP);
            if (wa0)
                await db.message.update({
                    where: { id: wa0.id },
                    data: {
                        status: MessageStatus.SENT,
                        providerMessageId: `wa-${wa0.id}`,
                        sentAt: T0,
                    },
                });
            return {
                lead,
                run,
                email0: email0.id,
                wa0: wa0?.id,
                email1: find(1, Channel.EMAIL).id,
                email3: find(3, Channel.EMAIL).id,
                enrollmentId: run.enrollments[0]!.id,
            };
        }

        const ses = (
            ref: number | string,
            type: ProviderEventJob['type'],
            extra: Partial<ProviderEventJob> = {},
        ): ProviderEventJob => ({
            provider: 'ses',
            eventId: `ses-test-${(counter += 1)}-${f.tag}`,
            messageRef: String(ref),
            type,
            detail: null,
            at: at(1),
            ...extra,
        });
        const aisensy = (
            ids: string[],
            type: ProviderEventJob['type'],
            extra: Partial<ProviderEventJob> = {},
        ): ProviderEventJob => ({
            provider: 'aisensy',
            eventId: `aisensy-test-${(counter += 1)}-${f.tag}`,
            providerMessageIds: ids,
            type,
            detail: null,
            at: at(1),
            ...extra,
        });

        const message = (id: number) =>
            db.message.findUniqueOrThrow({ where: { id } });
        const eventsOf = (id: number) =>
            db.messageEvent.findMany({
                where: { messageId: id },
                orderBy: { id: 'asc' },
            });

        describe('delivery, opens and clicks', () => {
            it('marks a sent message delivered, with the time the provider gave', async () => {
                const s = await sentLead('Deliver');
                const outcome = await service.apply(
                    ses(s.email0, 'delivered', { at: at(2) }),
                );
                expect(outcome).toBe('applied');
                const row = await message(s.email0);
                expect(row.status).toBe(MessageStatus.DELIVERED);
                expect(row.deliveredAt?.toISOString()).toBe(at(2));
                const events = await eventsOf(s.email0);
                expect(events.map((e) => e.type)).toEqual(['delivered']);
            });

            it('keeps the report as it was received', async () => {
                const s = await sentLead('Payload');
                await service.apply(
                    ses(s.email0, 'delivered', {
                        payload: { eventType: 'Delivery', mail: { a: 1 } },
                    }),
                );
                const [event] = await eventsOf(s.email0);
                expect(event!.payload).toEqual({
                    eventType: 'Delivery',
                    mail: { a: 1 },
                });
            });

            it('does nothing the second time it hears the same report', async () => {
                const s = await sentLead('Twice');
                const job = ses(s.email0, 'delivered');
                expect(await service.apply(job)).toBe('applied');
                expect(await service.apply(job)).toBe('duplicate');
                expect(await eventsOf(s.email0)).toHaveLength(1);
            });

            it('records an open beside the status, and keeps the first one', async () => {
                const s = await sentLead('Open');
                await service.apply(ses(s.email0, 'delivered', { at: at(1) }));
                await service.apply(ses(s.email0, 'opened', { at: at(5) }));
                await service.apply(ses(s.email0, 'opened', { at: at(9) }));
                const row = await message(s.email0);
                expect(row.status).toBe(MessageStatus.DELIVERED);
                expect(row.openedAt?.toISOString()).toBe(at(5));
                expect(await eventsOf(s.email0)).toHaveLength(3);
            });

            it('records a click and a delay', async () => {
                const s = await sentLead('Click');
                await service.apply(ses(s.email0, 'delayed', { at: at(2), detail: 'Delayed (MailboxFull)' }));
                await service.apply(ses(s.email0, 'clicked', { at: at(7), detail: 'https://example.com/x' }));
                const row = await message(s.email0);
                expect(row.status).toBe(MessageStatus.SENT);
                expect(row.delayedAt?.toISOString()).toBe(at(2));
                expect(row.clickedAt?.toISOString()).toBe(at(7));
            });

            it('does not move a delivered message back when a "sent" report arrives late', async () => {
                const s = await sentLead('Late');
                await service.apply(ses(s.email0, 'delivered'));
                await service.apply(ses(s.email0, 'sent'));
                expect((await message(s.email0)).status).toBe(
                    MessageStatus.DELIVERED,
                );
                expect(await eventsOf(s.email0)).toHaveLength(2);
            });

            it('learns what became of a message that "may or may not have gone"', async () => {
                const s = await sentLead('Unknown');
                await db.message.update({
                    where: { id: s.email0 },
                    data: { status: MessageStatus.UNKNOWN },
                });
                await service.apply(ses(s.email0, 'delivered'));
                expect((await message(s.email0)).status).toBe(
                    MessageStatus.DELIVERED,
                );
            });
        });

        describe('reports that arrive together', () => {
            it('applies a burst of reports for the same messages without any of them failing', async () => {
                // SES reports Delivery, Open and Click within moments of each other, and the worker takes
                // several at once. They must queue up behind each other, not deadlock.
                const leads = await Promise.all(
                    ['Burst1', 'Burst2', 'Burst3'].map((n) => sentLead(n)),
                );
                const jobs = leads.flatMap((s) =>
                    (['delivered', 'opened', 'clicked', 'opened', 'delayed'] as const).map(
                        (type, i) => ses(s.email0, type, { at: at(i + 1) }),
                    ),
                );
                const results = await Promise.allSettled(
                    jobs.map((job) => service.apply(job)),
                );
                const failed = results.filter((r) => r.status === 'rejected');
                expect(failed.map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
                for (const s of leads) {
                    const row = await message(s.email0);
                    expect(row.status).toBe(MessageStatus.DELIVERED);
                    expect(row.openedAt).not.toBeNull();
                    expect(row.clickedAt).not.toBeNull();
                    expect(await eventsOf(s.email0)).toHaveLength(5);
                }
            });

            it('applies a bounce and a delivery for the same message arriving at once', async () => {
                const s = await sentLead('Race');
                const [a, b] = await Promise.allSettled([
                    service.apply(
                        ses(s.email0, 'bounced', { permanent: true, detail: 'x' }),
                    ),
                    service.apply(ses(s.email0, 'delivered')),
                ]);
                expect(a.status).toBe('fulfilled');
                expect(b.status).toBe('fulfilled');
                // A bounce wins, whichever came first.
                expect((await message(s.email0)).status).toBe(MessageStatus.BOUNCED);
            });
        });

        describe('reports that do not belong to a message', () => {
            it('ignores a test email, an unknown id and a report for the wrong channel', async () => {
                const s = await sentLead('Strangers');
                expect(
                    await service.apply(ses('test-abc123', 'delivered')),
                ).toBe('unmatched');
                expect(await service.apply(ses(999_999_999, 'delivered'))).toBe(
                    'unmatched',
                );
                // An SES report that names a WhatsApp message.
                expect(await service.apply(ses(s.wa0!, 'delivered'))).toBe(
                    'unmatched',
                );
                expect((await message(s.wa0!)).status).toBe(MessageStatus.SENT);
            });

            it('asks to be tried again while the message is still being sent', async () => {
                const lead = await f.lead('Early');
                const run = await f.run({ leads: [lead], startAt: T0 });
                const [first] = await f.messages(run.id);
                for (const status of [
                    MessageStatus.SCHEDULED,
                    MessageStatus.QUEUED,
                    MessageStatus.SENDING,
                ]) {
                    await db.message.update({
                        where: { id: first!.id },
                        data: { status },
                    });
                    const job = ses(first!.id, 'delivered');
                    await expect(service.apply(job)).rejects.toBeInstanceOf(
                        MessageNotSentYetError,
                    );
                }
                // Nothing was recorded for the attempts that were put off.
                expect(await eventsOf(first!.id)).toHaveLength(0);
            });

            it('applies it once the message has been marked sent', async () => {
                const lead = await f.lead('Retry');
                const run = await f.run({ leads: [lead], startAt: T0 });
                const [first] = await f.messages(run.id);
                await db.message.update({
                    where: { id: first!.id },
                    data: { status: MessageStatus.SENDING },
                });
                const job = ses(first!.id, 'delivered');
                await expect(service.apply(job)).rejects.toThrow();
                await db.message.update({
                    where: { id: first!.id },
                    data: { status: MessageStatus.SENT },
                });
                expect(await service.apply(job)).toBe('applied');
                expect((await message(first!.id)).status).toBe(
                    MessageStatus.DELIVERED,
                );
            });
        });

        describe('bounces', () => {
            it('puts a permanently bounced address on the do-not-contact list and cancels the rest of its email', async () => {
                const s = await sentLead('HardBounce');
                const outcome = await service.apply(
                    ses(s.email0, 'bounced', {
                        permanent: true,
                        detail: 'Permanent bounce (General): smtp; 550 no such user',
                    }),
                );
                expect(outcome).toBe('applied');

                const row = await message(s.email0);
                expect(row.status).toBe(MessageStatus.BOUNCED);
                expect(row.lastError).toContain('550 no such user');

                const entry = await db.suppression.findUnique({
                    where: {
                        channel_address: {
                            channel: Channel.EMAIL,
                            address: s.lead.email,
                        },
                    },
                });
                expect(entry?.reason).toBe(SuppressionReason.HARD_BOUNCE);
                expect(entry?.note).toContain('550 no such user');

                // The emails still to come are cancelled; WhatsApp carries on; the lead stays in the run.
                expect((await message(s.email1)).status).toBe(
                    MessageStatus.CANCELLED,
                );
                expect((await message(s.email3)).status).toBe(
                    MessageStatus.CANCELLED,
                );
                expect((await message(s.email1)).lastError).toBe(
                    'The email address bounced',
                );
                expect((await message(s.wa0!)).status).toBe(MessageStatus.SENT);
                const enrollment = await db.enrollment.findUniqueOrThrow({
                    where: { id: s.enrollmentId },
                });
                expect(enrollment.status).toBe(EnrollmentStatus.ACTIVE);
            });

            it('treats a temporary bounce as a failed message but not a bad address', async () => {
                const s = await sentLead('SoftBounce');
                await service.apply(
                    ses(s.email0, 'bounced', {
                        permanent: false,
                        detail: 'Transient bounce (MailboxFull)',
                    }),
                );
                expect((await message(s.email0)).status).toBe(
                    MessageStatus.BOUNCED,
                );
                expect(
                    await db.suppression.count({
                        where: { address: s.lead.email },
                    }),
                ).toBe(0);
                expect((await message(s.email1)).status).toBe(
                    MessageStatus.SCHEDULED,
                );
            });

            it('lets a bounce follow a delivery', async () => {
                const s = await sentLead('LateBounce');
                await service.apply(ses(s.email0, 'delivered'));
                await service.apply(
                    ses(s.email0, 'bounced', { permanent: true, detail: 'Permanent bounce' }),
                );
                expect((await message(s.email0)).status).toBe(
                    MessageStatus.BOUNCED,
                );
            });

            it('does not let a delivery overwrite a bounce', async () => {
                const s = await sentLead('BounceFirst');
                await service.apply(
                    ses(s.email0, 'bounced', { permanent: false, detail: 'Transient bounce' }),
                );
                await service.apply(ses(s.email0, 'delivered'));
                const row = await message(s.email0);
                expect(row.status).toBe(MessageStatus.BOUNCED);
            });

            it('adds one entry however many bounces are reported', async () => {
                const s = await sentLead('Repeat');
                await service.apply(
                    ses(s.email0, 'bounced', { permanent: true, detail: 'a' }),
                );
                await service.apply(
                    ses(s.email0, 'bounced', { permanent: true, detail: 'b' }),
                );
                expect(
                    await db.suppression.count({
                        where: { address: s.lead.email },
                    }),
                ).toBe(1);
            });
        });

        describe('spam complaints', () => {
            it('stops the person on every channel', async () => {
                const s = await sentLead('Complain');
                await service.apply(ses(s.email0, 'delivered'));
                const outcome = await service.apply(
                    ses(s.email0, 'complained', {
                        detail: 'The recipient reported it as spam (abuse)',
                    }),
                );
                expect(outcome).toBe('applied');

                expect((await message(s.email0)).status).toBe(
                    MessageStatus.COMPLAINED,
                );
                const entry = await db.suppression.findUniqueOrThrow({
                    where: {
                        channel_address: {
                            channel: Channel.EMAIL,
                            address: s.lead.email,
                        },
                    },
                });
                expect(entry.reason).toBe(SuppressionReason.COMPLAINED);

                const enrollment = await db.enrollment.findUniqueOrThrow({
                    where: { id: s.enrollmentId },
                });
                expect(enrollment.status).toBe(EnrollmentStatus.STOPPED);
                expect(enrollment.stopReason).toBe(StopReason.COMPLAINED);
                expect(enrollment.activeKey).toBeNull();
                expect((await message(s.email1)).status).toBe(
                    MessageStatus.CANCELLED,
                );
                expect((await message(s.email1)).lastError).toBe(
                    'Marked as spam',
                );
                // What had already gone out keeps its own status.
                expect((await message(s.wa0!)).status).toBe(MessageStatus.SENT);
            });

            it('upgrades an earlier bounce entry for the same address', async () => {
                const s = await sentLead('BounceThenSpam');
                await service.apply(
                    ses(s.email0, 'bounced', { permanent: true, detail: 'x' }),
                );
                await service.apply(ses(s.email0, 'complained', { detail: 'spam' }));
                const entry = await db.suppression.findUniqueOrThrow({
                    where: {
                        channel_address: {
                            channel: Channel.EMAIL,
                            address: s.lead.email,
                        },
                    },
                });
                expect(entry.reason).toBe(SuppressionReason.COMPLAINED);
                expect((await message(s.email0)).status).toBe(
                    MessageStatus.COMPLAINED,
                );
            });
        });

        describe('failures reported by the provider', () => {
            it('marks a message SES rejected as failed, with the reason', async () => {
                const s = await sentLead('Rejected');
                await service.apply(
                    ses(s.email0, 'rejected', { detail: 'SES rejected it: Bad content' }),
                );
                const row = await message(s.email0);
                expect(row.status).toBe(MessageStatus.FAILED);
                expect(row.lastError).toBe('SES rejected it: Bad content');
            });
        });

        describe('WhatsApp reports from AiSensy', () => {
            it('finds the message by the id AiSensy gave back, and follows it through delivered and read', async () => {
                const s = await sentLead('WhatsApp');
                await service.apply(
                    aisensy([`wa-${s.wa0}`], 'delivered', { at: at(2) }),
                );
                await service.apply(
                    aisensy([`wa-${s.wa0}`], 'opened', { at: at(8) }),
                );
                const row = await message(s.wa0!);
                expect(row.status).toBe(MessageStatus.DELIVERED);
                expect(row.deliveredAt?.toISOString()).toBe(at(2));
                expect(row.openedAt?.toISOString()).toBe(at(8));
            });

            it('finds it by any of the ids a report carries', async () => {
                const s = await sentLead('AnyId');
                const outcome = await service.apply(
                    aisensy(['something-else', `wa-${s.wa0}`], 'delivered'),
                );
                expect(outcome).toBe('applied');
            });

            it('marks a failure, keeping the reason', async () => {
                const s = await sentLead('WaFailed');
                await service.apply(
                    aisensy([`wa-${s.wa0}`], 'failed', {
                        detail: 'Number is not on WhatsApp',
                    }),
                );
                const row = await message(s.wa0!);
                expect(row.status).toBe(MessageStatus.FAILED);
                expect(row.lastError).toBe('Number is not on WhatsApp');
            });

            it('ignores an id it never sent, and never touches an email', async () => {
                const s = await sentLead('WaStranger');
                expect(
                    await service.apply(aisensy(['wa-nobody'], 'delivered')),
                ).toBe('unmatched');
                // The same id on an email message is not a WhatsApp report for it.
                await db.message.update({
                    where: { id: s.email1 },
                    data: {
                        status: MessageStatus.SENT,
                        providerMessageId: 'shared-id',
                    },
                });
                expect(
                    await service.apply(aisensy(['shared-id'], 'delivered')),
                ).toBe('unmatched');
            });

            it('does not put anyone on the do-not-contact list for a WhatsApp failure', async () => {
                const s = await sentLead('WaNoSuppress');
                await service.apply(
                    aisensy([`wa-${s.wa0}`], 'failed', { detail: 'x' }),
                );
                expect(
                    await db.suppression.count({
                        where: { address: s.lead.email },
                    }),
                ).toBe(0);
            });
        });
    },
);
