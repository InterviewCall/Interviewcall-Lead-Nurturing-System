import type { SESv2Client } from '@aws-sdk/client-sesv2';
import { SendError } from '../send-error.js';
import type { OutgoingEmail } from './email-sender.js';
import { formatAddress, SesEmailSender } from './ses-email.sender.js';

const email: OutgoingEmail = {
    messageRef: '4821',
    from: { name: 'InterviewCall', email: 'nurture@example.com' },
    replyTo: 'support@example.com',
    configurationSet: 'nurture',
    to: 'priya@example.com',
    subject: 'Hello ünï',
    html: '<p>Hi</p>',
    text: 'Hi',
    unsubscribeUrl: 'https://nurture.example.com/u/token123',
};

const senderWith = (send: (command: any) => Promise<unknown>) =>
    new SesEmailSender({ send } as unknown as SESv2Client);
const failure = (error: unknown) =>
    senderWith(() => Promise.reject(error))
        .send(email)
        .catch((caught: SendError) => caught);
const awsError = (name: string, status: number) =>
    Object.assign(new Error('boom'), {
        name,
        $metadata: { httpStatusCode: status },
    });
const nodeError = (code: string) => Object.assign(new Error(code), { code });

describe('SesEmailSender', () => {
    it('leaves the unsubscribe headers out of mail that has no unsubscribe link', async () => {
        const send = vi.fn().mockResolvedValue({ MessageId: 'ses-2' });
        const { unsubscribeUrl: _omitted, ...transactional } = email;
        await senderWith(send).send(transactional);
        expect(send.mock.calls[0][0].input.Content.Simple.Headers).toBeUndefined();
    });

    it('sends with the run sender, the message tag and one-click unsubscribe headers', async () => {
        const send = vi.fn().mockResolvedValue({ MessageId: 'ses-1' });
        await expect(senderWith(send).send(email)).resolves.toEqual({
            providerMessageId: 'ses-1',
        });
        expect(send.mock.calls[0][0].input).toEqual({
            FromEmailAddress: '"InterviewCall" <nurture@example.com>',
            Destination: { ToAddresses: ['priya@example.com'] },
            ReplyToAddresses: ['support@example.com'],
            ConfigurationSetName: 'nurture',
            EmailTags: [{ Name: 'messageRef', Value: '4821' }],
            Content: {
                Simple: {
                    Subject: { Data: 'Hello ünï', Charset: 'UTF-8' },
                    Body: {
                        Html: { Data: '<p>Hi</p>', Charset: 'UTF-8' },
                        Text: { Data: 'Hi', Charset: 'UTF-8' },
                    },
                    Headers: [
                        {
                            Name: 'List-Unsubscribe',
                            Value: '<https://nurture.example.com/u/token123>',
                        },
                        {
                            Name: 'List-Unsubscribe-Post',
                            Value: 'List-Unsubscribe=One-Click',
                        },
                    ],
                },
            },
        });
    });

    it.each([
        ['MessageRejected', 400],
        ['MailFromDomainNotVerifiedException', 400],
        ['AccountSuspendedException', 400],
        ['SomethingElse', 403],
    ])('treats %s (%i) as permanent', async (name, status) => {
        expect(await failure(awsError(name, status))).toMatchObject({
            kind: 'permanent',
        });
    });

    it.each([
        ['TooManyRequestsException', 429],
        ['ThrottlingException', 400],
        ['InternalFailure', 500],
        ['ServiceUnavailable', 503],
    ])('treats %s (%i) as temporary', async (name, status) => {
        expect(await failure(awsError(name, status))).toMatchObject({
            kind: 'temporary',
        });
    });

    it('retries when no connection was ever made', async () => {
        expect(await failure(nodeError('ECONNREFUSED'))).toMatchObject({
            kind: 'temporary',
        });
        expect(
            await failure(
                Object.assign(new Error('none'), {
                    name: 'CredentialsProviderError',
                }),
            ),
        ).toMatchObject({ kind: 'temporary' });
    });

    it('does not claim to know what happened after a timeout or a dropped connection', async () => {
        expect(
            await failure(
                Object.assign(new Error('slow'), { name: 'TimeoutError' }),
            ),
        ).toMatchObject({ kind: 'unknown' });
        expect(await failure(nodeError('ECONNRESET'))).toMatchObject({
            kind: 'unknown',
        });
    });

    it('treats an answer without a message id as unknown', async () => {
        await expect(
            senderWith(async () => ({})).send(email),
        ).rejects.toMatchObject({ kind: 'unknown' });
    });

    it('formats the From line safely', () => {
        expect(
            formatAddress({ name: 'A "B"\r\n<x>', email: 'a@example.com' }),
        ).toBe('"A Bx" <a@example.com>');
        expect(formatAddress({ name: '', email: 'a@example.com' })).toBe(
            'a@example.com',
        );
        expect(formatAddress({ name: 'অভি', email: 'a@example.com' })).toMatch(
            /^=\?UTF-8\?B\?.+\?= <a@example\.com>$/,
        );
    });
});
