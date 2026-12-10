import { JOBS } from '@app/contracts';
import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { EmailSendProcessor, WhatsAppSendProcessor } from './send.processor.js';
import { SendService } from './send.service.js';
import { TeamWelcomeService } from './team-welcome.service.js';
import { TestSendService } from './test-send.service.js';

const job = (name: string, data: unknown, attemptsMade = 0) =>
    ({ id: 'j1', name, data, attemptsMade, opts: { attempts: 3 } }) as Job;

/**
 * Both processors share one base class that takes the services in its constructor. A base class with no decorator of
 * its own gets no type information from TypeScript, so Nest would build the processors with nothing injected and every
 * send would fail with "Cannot read properties of undefined". This builds them the way the worker does.
 */
describe.each([
    ['email', EmailSendProcessor],
    ['whatsapp', WhatsAppSendProcessor],
])('the %s send processor', (_channel, Processor) => {
    async function build() {
        const sender = { send: vi.fn(async () => undefined) };
        const testSender = { send: vi.fn(async () => ({ ok: true })) };
        const welcomer = { send: vi.fn(async () => ({ providerMessageId: 'w' })) };
        const module = await Test.createTestingModule({
            providers: [
                Processor,
                { provide: SendService, useValue: sender },
                { provide: TestSendService, useValue: testSender },
                { provide: TeamWelcomeService, useValue: welcomer },
            ],
        }).compile();
        return { processor: module.get(Processor), sender, testSender, welcomer };
    }

    it('is given the send service by the container', async () => {
        const { processor, sender } = await build();
        await processor.process(job(JOBS.sendMessage, { messageId: 7 }));
        expect(sender.send).toHaveBeenCalledWith(7, false);
    });

    it('tells the send service when this is the last attempt', async () => {
        const { processor, sender } = await build();
        await processor.process(job(JOBS.sendMessage, { messageId: 7 }, 2));
        expect(sender.send).toHaveBeenCalledWith(7, true);
    });

    it('is given the test send service by the container', async () => {
        const { processor, testSender } = await build();
        const data = { to: 'a@example.com' };
        await processor.process(job(JOBS.testSend, data));
        expect(testSender.send).toHaveBeenCalledWith(data);
    });

    it('is given the team welcome service by the container', async () => {
        const { processor, welcomer } = await build();
        const data = { userId: 4, invitedById: 1 };
        await processor.process(job(JOBS.sendTeamWelcome, data));
        expect(welcomer.send).toHaveBeenCalledWith(data);
    });

    it('refuses a send job without a message id', async () => {
        const { processor, sender } = await build();
        await expect(
            processor.process(job(JOBS.sendMessage, {})),
        ).rejects.toThrow(/no message id/);
        expect(sender.send).not.toHaveBeenCalled();
    });
});
