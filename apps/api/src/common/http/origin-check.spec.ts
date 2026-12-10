import { originCheck } from './origin-check.js';

const run = (
    middleware: ReturnType<typeof originCheck>,
    req: { method: string; path: string; headers: { origin?: string } },
) => {
    const next = vi.fn();
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    middleware(req as never, { status } as never, next);
    return { next, status, json };
};

describe('originCheck', () => {
    const check = originCheck(['https://app.example'], ['/api/v1/webhooks/']);

    it('lets safe methods through from anywhere', () => {
        const { next } = run(check, {
            method: 'GET',
            path: '/api/v1/leads',
            headers: { origin: 'https://evil.example' },
        });
        expect(next).toHaveBeenCalled();
    });

    it('refuses a state-changing request from an unknown origin', () => {
        const { next, status } = run(check, {
            method: 'POST',
            path: '/api/v1/leads',
            headers: { origin: 'https://evil.example' },
        });
        expect(next).not.toHaveBeenCalled();
        expect(status).toHaveBeenCalledWith(403);
    });

    it('lets one from a listed origin, or with no origin, through', () => {
        for (const origin of ['https://app.example', undefined]) {
            const { next } = run(check, {
                method: 'POST',
                path: '/api/v1/leads',
                headers: { origin },
            });
            expect(next).toHaveBeenCalled();
        }
    });

    it('does not apply to the public paths it was told about', () => {
        const { next } = run(check, {
            method: 'POST',
            path: '/api/v1/webhooks/ses',
            headers: { origin: 'https://evil.example' },
        });
        expect(next).toHaveBeenCalled();
    });

    it('does not apply to a path that only looks like a public one', () => {
        const { next, status } = run(check, {
            method: 'POST',
            path: '/api/v1/leads/webhooks/',
            headers: { origin: 'https://evil.example' },
        });
        expect(next).not.toHaveBeenCalled();
        expect(status).toHaveBeenCalledWith(403);
    });
});
