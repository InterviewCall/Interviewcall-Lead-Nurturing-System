import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/types/app-config.types.js';
import { AlertNotifier, alertMessage } from './alert-notifier.js';
import type { AlertsService } from './alerts.service.js';
import type { Alert } from './types/alert.types.js';

const warn = (key: string): Alert => ({
    key,
    severity: 'warning',
    title: `Title ${key}`,
    detail: `Detail ${key}`,
});

/** Redis as far as the notifier uses it: keys that expire, set only when absent, and deleted. */
function fakeRedis() {
    const keys = new Set<string>();
    return {
        keys,
        set: vi.fn(async (key: string, _v: string, _ex: string, _s: number, nx: string) => {
            expect(nx).toBe('NX');
            if (keys.has(key)) return null;
            keys.add(key);
            return 'OK';
        }),
        del: vi.fn(async (...gone: string[]) => {
            for (const key of gone) keys.delete(key);
            return gone.length;
        }),
    };
}

function setup(current: () => Alert[]) {
    const redis = fakeRedis();
    const alerts = { current: vi.fn(async () => current()) } as unknown as AlertsService;
    const config = {
        alerts: { webhookUrl: 'https://hooks.example/x', checkMinutes: 5 },
    } as AppConfig;
    const notifier = new AlertNotifier(
        alerts,
        redis as never,
        { prefix: 'test' } as never,
        config,
    );
    return { notifier, redis };
}

describe('alertMessage', () => {
    it('lists each alert with its seriousness, for both Slack and Discord', () => {
        const message = alertMessage([
            { ...warn('a'), severity: 'critical' },
            warn('b'),
        ]);
        expect(message.text).toBe(message.content);
        expect(message.text).toContain('🔴 Title a: Detail a');
        expect(message.text).toContain('🟠 Title b: Detail b');
    });
});

describe('AlertNotifier.check', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('posts a new problem once, not on every check', async () => {
        const { notifier } = setup(() => [warn('worker_silent')]);
        expect((await notifier.check()).posted).toHaveLength(1);
        expect((await notifier.check()).posted).toHaveLength(0);
        expect(fetchMock).toHaveBeenCalledOnce();
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('https://hooks.example/x');
        expect(JSON.parse(init.body).text).toContain('Title worker_silent');
    });

    it('posts it again after it has cleared and come back', async () => {
        let now: Alert[] = [warn('bounce_rate')];
        const { notifier } = setup(() => now);
        await notifier.check();
        now = [];
        await notifier.check();
        now = [warn('bounce_rate')];
        expect((await notifier.check()).posted).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('only posts what is new when another problem joins', async () => {
        let now: Alert[] = [warn('a')];
        const { notifier } = setup(() => now);
        await notifier.check();
        now = [warn('a'), warn('messages_late')];
        const { posted } = await notifier.check();
        expect(posted.map((a) => a.key)).toEqual(['messages_late']);
    });

    it('does not post information, only what needs attention', async () => {
        const { notifier } = setup(() => [
            { ...warn('failures_recent'), severity: 'info' },
        ]);
        expect((await notifier.check()).posted).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('survives a webhook that is down, and tries again at the next check', async () => {
        fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
        const { notifier, redis } = setup(() => [warn('a')]);
        expect((await notifier.check()).posted).toEqual([]);
        // Nobody was told, so it must not be marked as told.
        expect(redis.keys.size).toBe(0);
        expect((await notifier.check()).posted).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
