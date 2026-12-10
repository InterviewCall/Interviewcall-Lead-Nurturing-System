import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JOBS } from '@app/contracts';
import request from 'supertest';
import { SNS_FETCH } from '../src/webhooks/ses/sns-verifier.js';
import { api, buildApp, createFakeDatabase, fakeQueues } from './support/harness.js';
import {
    sesEvent,
    signedSnsMessage,
    TEST_PUBLIC_KEY,
    TOPIC_ARN,
} from './support/sns-fixture.js';

const SECRET = 'a-shared-aisensy-secret';

describe('webhooks (HTTP)', () => {
    let app: NestExpressApplication;
    const fetched: string[] = [];
    let failFetch = false;

    beforeAll(async () => {
        process.env.MAIL_EVENTS_TOPIC_ARN = TOPIC_ARN;
        process.env.AISENSY_WEBHOOK_SECRET = SECRET;
        app = await buildApp(createFakeDatabase(), {
            configure: (builder) =>
                builder.overrideProvider(SNS_FETCH).useValue(async (url: string) => {
                    fetched.push(url);
                    if (failFetch) throw new Error('AWS is down');
                    // The verifier accepts a public key where AWS would publish a certificate.
                    return TEST_PUBLIC_KEY;
                }),
        });
    });

    afterAll(async () => {
        await app.close();
        delete process.env.MAIL_EVENTS_TOPIC_ARN;
        delete process.env.AISENSY_WEBHOOK_SECRET;
    });

    beforeEach(() => {
        fakeQueues.add.mockClear();
        fetched.length = 0;
        failFetch = false;
    });

    /** SNS posts its JSON as text/plain. */
    const postSns = (message: Record<string, string>) =>
        request(app.getHttpServer())
            .post(api('/webhooks/ses'))
            .set('Content-Type', 'text/plain; charset=UTF-8')
            .send(JSON.stringify(message));

    const queued = () =>
        fakeQueues.add.mock.calls.map(([name, data, options]) => ({
            name,
            data: data as Record<string, unknown>,
            options: options as { jobId: string },
        }));

    describe('SES, through SNS', () => {
        it('queues a delivery report for the worker', async () => {
            const res = await postSns(
                signedSnsMessage({
                    MessageId: 'aaaa-1111',
                    Message: sesEvent('Delivery', '42', {
                        delivery: { timestamp: '2026-12-09T10:00:00.000Z' },
                    }),
                }),
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ result: 'queued' });
            expect(queued()).toHaveLength(1);
            const [job] = queued();
            expect(job!.name).toBe(JOBS.applyProviderEvent);
            expect(job!.options.jobId).toBe('ses-aaaa-1111');
            expect(job!.data).toMatchObject({
                provider: 'ses',
                eventId: 'ses-aaaa-1111',
                messageRef: '42',
                type: 'delivered',
                at: '2026-12-09T10:00:00.000Z',
            });
        });

        it('also takes it as application/json', async () => {
            const res = await request(app.getHttpServer())
                .post(api('/webhooks/ses'))
                .send(
                    signedSnsMessage({
                        Message: sesEvent('Open', '7'),
                    }),
                );
            expect(res.status).toBe(200);
            expect(queued()[0]!.data).toMatchObject({
                type: 'opened',
                messageRef: '7',
            });
        });

        it('passes on that a bounce was permanent, and what the report said', async () => {
            await postSns(
                signedSnsMessage({
                    Message: sesEvent('Bounce', '9', {
                        bounce: {
                            bounceType: 'Permanent',
                            bounceSubType: 'General',
                            bouncedRecipients: [
                                { diagnosticCode: 'smtp; 550 user unknown' },
                            ],
                        },
                    }),
                }),
            );
            expect(queued()[0]!.data).toMatchObject({
                type: 'bounced',
                permanent: true,
                detail: 'Permanent bounce (General): smtp; 550 user unknown',
            });
        });

        it('queues a complaint', async () => {
            await postSns(
                signedSnsMessage({
                    Message: sesEvent('Complaint', '9', {
                        complaint: { complaintFeedbackType: 'abuse' },
                    }),
                }),
            );
            expect(queued()[0]!.data).toMatchObject({ type: 'complained' });
        });

        it('ignores a report that is not about one of our emails', async () => {
            const res = await postSns(
                signedSnsMessage({
                    Message: JSON.stringify({
                        eventType: 'Delivery',
                        mail: { tags: {} },
                    }),
                }),
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ result: 'ignored' });
            expect(queued()).toHaveLength(0);
        });

        it('refuses a message with a bad signature', async () => {
            const message = signedSnsMessage({
                Message: sesEvent('Delivery', '1'),
            });
            const res = await postSns({
                ...message,
                Message: sesEvent('Delivery', '2'),
            });
            expect(res.status).toBe(403);
            expect(queued()).toHaveLength(0);
        });

        it('refuses a message for another topic before fetching anything', async () => {
            const res = await postSns(
                signedSnsMessage({
                    TopicArn: 'arn:aws:sns:ap-south-1:123456789012:someone-else',
                    Message: sesEvent('Delivery', '1'),
                }),
            );
            expect(res.status).toBe(403);
            expect(fetched).toHaveLength(0);
            expect(queued()).toHaveLength(0);
        });

        it('refuses a certificate that is not on an SNS address', async () => {
            const res = await postSns(
                signedSnsMessage({
                    SigningCertURL: 'https://evil.example/cert.pem',
                    Message: sesEvent('Delivery', '1'),
                }),
            );
            expect(res.status).toBe(403);
            expect(fetched).toHaveLength(0);
        });

        it('says it is a bad request when the body is not an SNS message', async () => {
            const notJson = await request(app.getHttpServer())
                .post(api('/webhooks/ses'))
                .set('Content-Type', 'text/plain')
                .send('hello');
            expect(notJson.status).toBe(400);
            const wrongShape = await request(app.getHttpServer())
                .post(api('/webhooks/ses'))
                .send({ hello: 'world' });
            expect(wrongShape.status).toBe(400);
        });

        it('confirms a subscription by fetching the address AWS gave', async () => {
            const subscribeUrl =
                'https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc';
            const res = await postSns(
                signedSnsMessage({
                    Type: 'SubscriptionConfirmation',
                    Message: 'You have chosen to subscribe',
                    SubscribeURL: subscribeUrl,
                    Token: 'abc',
                }),
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ result: 'subscribed' });
            // The certificate was fetched once already, by an earlier test, and is kept.
            expect(fetched).toContain(subscribeUrl);
        });

        it('never fetches a confirmation address that is not SNS', async () => {
            const res = await postSns(
                signedSnsMessage({
                    Type: 'SubscriptionConfirmation',
                    Message: 'You have chosen to subscribe',
                    SubscribeURL: 'https://evil.example/confirm',
                    Token: 'abc',
                }),
            );
            expect(res.status).toBe(400);
            expect(fetched).not.toContain('https://evil.example/confirm');
        });

        it('lets SNS try again when confirming fails', async () => {
            const subscribeUrl =
                'https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc';
            // The certificate is fetched first, then the confirmation: fail the second.
            let calls = 0;
            const failing = await buildApp(createFakeDatabase(), {
                configure: (builder) =>
                    builder.overrideProvider(SNS_FETCH).useValue(async () => {
                        calls += 1;
                        if (calls > 1) throw new Error('AWS is down');
                        return TEST_PUBLIC_KEY;
                    }),
            });
            const res = await request(failing.getHttpServer())
                .post(api('/webhooks/ses'))
                .set('Content-Type', 'text/plain')
                .send(
                    JSON.stringify(
                        signedSnsMessage({
                            Type: 'SubscriptionConfirmation',
                            Message: 'subscribe',
                            SubscribeURL: subscribeUrl,
                            Token: 'abc',
                        }),
                    ),
                );
            await failing.close();
            expect(res.status).toBe(503);
        });

        it('notes when AWS removes the subscription', async () => {
            const res = await postSns(
                signedSnsMessage({
                    Type: 'UnsubscribeConfirmation',
                    Message: 'You have been unsubscribed',
                    SubscribeURL: 'https://sns.ap-south-1.amazonaws.com/?x=1',
                    Token: 'abc',
                }),
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ result: 'unsubscribed' });
        });

        it('needs no session, and no allowed origin', async () => {
            const res = await request(app.getHttpServer())
                .post(api('/webhooks/ses'))
                .set('Origin', 'https://anywhere.example')
                .set('Content-Type', 'text/plain')
                .send(
                    JSON.stringify(
                        signedSnsMessage({ Message: sesEvent('Send', '3') }),
                    ),
                );
            expect(res.status).toBe(200);
        });

        it('is off until a topic is set up', async () => {
            const topic = process.env.MAIL_EVENTS_TOPIC_ARN;
            delete process.env.MAIL_EVENTS_TOPIC_ARN;
            const off = await buildApp(createFakeDatabase());
            process.env.MAIL_EVENTS_TOPIC_ARN = topic;
            const res = await request(off.getHttpServer())
                .post(api('/webhooks/ses'))
                .send(signedSnsMessage({ Message: sesEvent('Send', '3') }));
            await off.close();
            expect(res.status).toBe(503);
        });
    });

    describe('AiSensy', () => {
        const report = {
            topic: 'message.status.updated',
            data: {
                message: { id: 'wa-77', status: 'DELIVERED' },
            },
        };

        it('queues a status report that carries the secret in a header', async () => {
            const res = await request(app.getHttpServer())
                .post(api('/webhooks/aisensy'))
                .set('X-Webhook-Secret', SECRET)
                .send(report);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ received: 1 });
            const [job] = queued();
            expect(job!.name).toBe(JOBS.applyProviderEvent);
            expect(job!.data).toMatchObject({
                provider: 'aisensy',
                type: 'delivered',
                providerMessageIds: ['wa-77'],
            });
            expect(job!.options.jobId).toBe(job!.data.eventId);
        });

        it('takes the secret as a bearer token or in the address', async () => {
            const bearer = await request(app.getHttpServer())
                .post(api('/webhooks/aisensy'))
                .set('Authorization', `Bearer ${SECRET}`)
                .send(report);
            const query = await request(app.getHttpServer())
                .post(api(`/webhooks/aisensy?secret=${SECRET}`))
                .send(report);
            expect(bearer.status).toBe(200);
            expect(query.status).toBe(200);
        });

        it('refuses a wrong secret or none', async () => {
            const wrong = await request(app.getHttpServer())
                .post(api('/webhooks/aisensy'))
                .set('X-Webhook-Secret', 'not-the-secret')
                .send(report);
            const none = await request(app.getHttpServer())
                .post(api('/webhooks/aisensy'))
                .send(report);
            expect(wrong.status).toBe(403);
            expect(none.status).toBe(403);
            expect(queued()).toHaveLength(0);
        });

        it('answers 200 to a post that is not a status report, so it is not sent again', async () => {
            const res = await request(app.getHttpServer())
                .post(api('/webhooks/aisensy'))
                .set('X-Webhook-Secret', SECRET)
                .send({ topic: 'message.created', data: { text: 'Hi' } });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ received: 0 });
            expect(queued()).toHaveLength(0);
        });

        it('is off until a secret is set', async () => {
            const secret = process.env.AISENSY_WEBHOOK_SECRET;
            delete process.env.AISENSY_WEBHOOK_SECRET;
            const off = await buildApp(createFakeDatabase());
            process.env.AISENSY_WEBHOOK_SECRET = secret;
            const res = await request(off.getHttpServer())
                .post(api('/webhooks/aisensy'))
                .send(report);
            await off.close();
            expect(res.status).toBe(503);
        });
    });
});

