import { SES_MESSAGE_TAG } from '@app/contracts';
import { sesEvent } from '../../../test/support/sns-fixture.js';
import { interpretSesEvent } from './ses-event.js';

const REF = '12345';

describe('interpretSesEvent', () => {
    it('reads a send', () => {
        expect(interpretSesEvent(sesEvent('Send', REF))).toEqual({
            ref: REF,
            type: 'sent',
            detail: null,
            at: new Date('2026-12-05T08:00:00.000Z'),
        });
    });

    it('reads a delivery and prefers its own timestamp', () => {
        const update = interpretSesEvent(
            sesEvent('Delivery', REF, {
                delivery: { timestamp: '2026-12-05T08:00:05.000Z' },
            }),
        );
        expect(update).toMatchObject({
            type: 'delivered',
            at: new Date('2026-12-05T08:00:05.000Z'),
        });
    });

    it("reads a permanent bounce with the mail server's explanation", () => {
        const update = interpretSesEvent(
            sesEvent('Bounce', REF, {
                bounce: {
                    bounceType: 'Permanent',
                    bounceSubType: 'General',
                    timestamp: '2026-12-05T08:00:03.000Z',
                    bouncedRecipients: [
                        {
                            emailAddress: 'a@b.com',
                            status: '5.1.1',
                            diagnosticCode: 'smtp; 550 5.1.1 user unknown',
                        },
                    ],
                },
            }),
        );
        expect(update).toMatchObject({
            type: 'bounced',
            permanent: true,
            detail: 'Permanent bounce (General): smtp; 550 5.1.1 user unknown',
        });
    });

    it('does not treat a temporary bounce as a bad address', () => {
        const update = interpretSesEvent(
            sesEvent('Bounce', REF, { bounce: { bounceType: 'Transient' } }),
        );
        expect(update).toMatchObject({
            type: 'bounced',
            permanent: false,
            detail: 'Transient bounce',
        });
    });

    it('reads a complaint', () => {
        const update = interpretSesEvent(
            sesEvent('Complaint', REF, {
                complaint: { complaintFeedbackType: 'abuse' },
            }),
        );
        expect(update).toMatchObject({
            type: 'complained',
            detail: 'The recipient reported it as spam (abuse)',
        });
    });

    it('reads a rejection', () => {
        const update = interpretSesEvent(
            sesEvent('Reject', REF, { reject: { reason: 'Bad content' } }),
        );
        expect(update).toMatchObject({
            type: 'rejected',
            detail: 'SES rejected it: Bad content',
        });
    });

    it('reads a rendering failure', () => {
        const update = interpretSesEvent(
            sesEvent('Rendering Failure', REF, {
                failure: { errorMessage: 'missing value' },
            }),
        );
        expect(update).toMatchObject({
            type: 'rendering_failed',
            detail: 'SES could not render it: missing value',
        });
    });

    it('reads a delay', () => {
        const update = interpretSesEvent(
            sesEvent('DeliveryDelay', REF, {
                deliveryDelay: {
                    delayType: 'MailboxFull',
                    delayedRecipients: [{ diagnosticCode: '452 mailbox full' }],
                },
            }),
        );
        expect(update).toMatchObject({
            type: 'delayed',
            detail: 'Delayed (MailboxFull): 452 mailbox full',
        });
    });

    it('reads opens and clicks', () => {
        expect(interpretSesEvent(sesEvent('Open', REF))).toMatchObject({
            type: 'opened',
            detail: null,
        });
        const click = interpretSesEvent(
            sesEvent('Click', REF, {
                click: { link: 'https://example.com/check' },
            }),
        );
        expect(click).toMatchObject({
            type: 'clicked',
            detail: 'https://example.com/check',
        });
    });

    it('understands the older notificationType field', () => {
        const raw = JSON.stringify({
            notificationType: 'Delivery',
            mail: { tags: { [SES_MESSAGE_TAG]: [REF] } },
        });
        expect(interpretSesEvent(raw)).toMatchObject({ type: 'delivered' });
    });

    it('keeps long explanations within the column', () => {
        const update = interpretSesEvent(
            sesEvent('Bounce', REF, {
                bounce: {
                    bounceType: 'Permanent',
                    bouncedRecipients: [{ diagnosticCode: 'x'.repeat(2000) }],
                },
            }),
        );
        expect(update!.detail!.length).toBe(500);
    });

    it('falls back to now when a timestamp is unusable', () => {
        const raw = JSON.stringify({
            eventType: 'Send',
            mail: { timestamp: 'garbage', tags: { [SES_MESSAGE_TAG]: [REF] } },
        });
        expect(
            Math.abs(interpretSesEvent(raw)!.at.getTime() - Date.now()),
        ).toBeLessThan(5000);
    });

    it.each([
        [
            'an event for an email we did not tag',
            JSON.stringify({ eventType: 'Delivery', mail: { tags: {} } }),
        ],
        ['an event with a malformed tag', sesEvent('Delivery', 'has spaces!')],
        ['an event type we do not track', sesEvent('Subscription', REF)],
        [
            'an event with no mail section',
            JSON.stringify({ eventType: 'Delivery' }),
        ],
        ['text that is not JSON', 'Successfully validated SNS topic'],
        ['JSON that is not an object', '42'],
    ])('ignores %s', (_label, raw) => {
        expect(interpretSesEvent(raw)).toBeNull();
    });
});
