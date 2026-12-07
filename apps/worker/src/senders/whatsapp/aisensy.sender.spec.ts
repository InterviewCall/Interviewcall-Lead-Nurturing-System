import type { SendError } from '../send-error.js';
import { AiSensySender } from './aisensy.sender.js';

const settings = {
    apiKey: 'test-key-123',
    apiUrl: 'https://backend.aisensy.com/campaign/t1/api',
    source: 'Lead nurture',
};
const message = {
    messageRef: '4821',
    campaignName: 'ProblemDiagnosisWorkr',
    phone: '+919876543210',
    userName: 'Priya Nair',
    templateParams: ['Priya'],
};

const reply = (status: number, body = '') =>
    vi.fn().mockResolvedValue(new Response(body, { status }));
const failure = (fetchImpl: any) =>
    new AiSensySender(settings, fetchImpl)
        .send(message)
        .catch((caught: SendError) => caught as any);

describe('AiSensySender', () => {
    it('posts the campaign request and keeps the message id', async () => {
        const fetchImpl = reply(
            200,
            '{"success":"true","submitted_message_id":"wa-77"}',
        );
        await expect(
            new AiSensySender(settings, fetchImpl).send(message),
        ).resolves.toEqual({ providerMessageId: 'wa-77' });

        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(settings.apiUrl);
        expect(JSON.parse(init.body)).toEqual({
            apiKey: 'test-key-123',
            campaignName: 'ProblemDiagnosisWorkr',
            destination: '919876543210',
            userName: 'Priya Nair',
            source: 'Lead nurture',
            templateParams: ['Priya'],
        });
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it.each([400, 401, 404])('treats a %i as permanent', async (status) => {
        const error = await failure(reply(status, 'campaign not live'));
        expect(error.kind).toBe('permanent');
        expect(error.message).toBe(
            `AiSensy responded ${status}: campaign not live`,
        );
    });

    it.each([429, 500, 503])('treats a %i as temporary', async (status) => {
        expect((await failure(reply(status))).kind).toBe('temporary');
    });

    it('retries when no connection was made, and never puts the API key in the error', async () => {
        const refused = new TypeError('fetch failed', {
            cause: Object.assign(new Error('refused'), {
                code: 'ECONNREFUSED',
            }),
        });
        const error = await failure(vi.fn().mockRejectedValue(refused));
        expect(error.kind).toBe('temporary');
        expect(error.message).not.toContain('test-key-123');
    });

    it('never assumes a timed-out message was not sent', async () => {
        const timeout = new DOMException(
            'The operation timed out',
            'TimeoutError',
        );
        expect((await failure(vi.fn().mockRejectedValue(timeout))).kind).toBe(
            'unknown',
        );
    });

    it.each(['', 'OK', '{"success":"true"}'])(
        'treats a success without a message id (%j) as unknown',
        async (body) => {
            expect((await failure(reply(200, body))).kind).toBe('unknown');
        },
    );

    it('truncates a long error body', async () => {
        expect(
            (await failure(reply(400, 'x'.repeat(5000)))).message.length,
        ).toBeLessThan(400);
    });
});
