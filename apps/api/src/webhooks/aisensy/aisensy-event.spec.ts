import { readAisensyEvents } from './aisensy-event.js';

describe('readAisensyEvents', () => {
    it('reads a flat status report', () => {
        const [event] = readAisensyEvents({
            messageId: 'wa-77',
            status: 'DELIVERED',
            timestamp: '2026-12-09T10:00:00.000Z',
        });
        expect(event).toMatchObject({
            provider: 'aisensy',
            providerMessageIds: ['wa-77'],
            type: 'delivered',
            detail: null,
            at: '2026-12-09T10:00:00.000Z',
        });
        expect(event!.eventId).toMatch(/^aisensy-[0-9a-f]{40}$/);
    });

    it('reads a report nested in an envelope, with every id it carries', () => {
        const events = readAisensyEvents({
            topic: 'message.status.updated',
            data: {
                message: {
                    id: 'abc',
                    submitted_message_id: 'wa-77',
                    status: 'read',
                    updated_at: '2026-12-09T10:05:00Z',
                },
            },
        });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: 'opened',
            providerMessageIds: ['wa-77', 'abc'],
        });
    });

    it('reads a report in the WhatsApp Cloud API shape, with seconds for a time', () => {
        const events = readAisensyEvents({
            entry: [
                {
                    changes: [
                        {
                            value: {
                                statuses: [
                                    {
                                        id: 'wamid.X',
                                        status: 'delivered',
                                        timestamp: '1750263773',
                                    },
                                    {
                                        id: 'wamid.Y',
                                        status: 'failed',
                                        timestamp: '1750263780',
                                        errors: [
                                            {
                                                title: 'Message undeliverable',
                                            },
                                        ],
                                    },
                                ],
                            },
                        },
                    ],
                },
            ],
        });
        expect(events.map((e) => e.type)).toEqual(['delivered', 'failed']);
        expect(events[0]!.at).toBe(new Date(1750263773 * 1000).toISOString());
        expect(events[1]!.detail).toBe('Message undeliverable');
    });

    it('keeps the reason of a failure, and a default when there is none', () => {
        const [withReason] = readAisensyEvents({
            id: 'wa-1',
            status: 'failed',
            failed_reason: 'Number is not on WhatsApp',
        });
        const [without] = readAisensyEvents({ id: 'wa-2', status: 'FAILED' });
        expect(withReason!.detail).toBe('Number is not on WhatsApp');
        expect(without!.detail).toBe('Failed');
    });

    it('understands milliseconds and ISO strings', () => {
        const [ms] = readAisensyEvents({
            id: 'wa-1',
            status: 'sent',
            timestamp: 1750263773000,
        });
        expect(ms!.at).toBe(new Date(1750263773000).toISOString());
    });

    it('gives the same event the same id, so a repeat is one job', () => {
        const body = {
            id: 'wa-1',
            status: 'delivered',
            timestamp: '2026-12-09T10:00:00Z',
        };
        expect(readAisensyEvents(body)[0]!.eventId).toBe(
            readAisensyEvents({ ...body })[0]!.eventId,
        );
        expect(readAisensyEvents({ ...body, status: 'read' })[0]!.eventId).not.toBe(
            readAisensyEvents(body)[0]!.eventId,
        );
    });

    it('reads nothing from posts that are not message status reports', () => {
        expect(readAisensyEvents({})).toEqual([]);
        expect(readAisensyEvents(null)).toEqual([]);
        expect(readAisensyEvents('hello')).toEqual([]);
        expect(
            readAisensyEvents({
                topic: 'message.created',
                data: { message: { id: 'in-1', text: 'Hi', status: 'queued' } },
            }),
        ).toEqual([]);
        // A status with no id to find the message by.
        expect(readAisensyEvents({ status: 'delivered' })).toEqual([]);
    });

    it('does not walk forever through a huge payload', () => {
        let deep: Record<string, unknown> = { id: 'x', status: 'delivered' };
        for (let i = 0; i < 5_000; i += 1) deep = { next: deep };
        expect(() => readAisensyEvents(deep)).not.toThrow();
    });
});
