import { loadWorkerConfig } from './worker.config.js';

describe('loadWorkerConfig', () => {
    it('prints messages instead of sending them in development', () => {
        const config = loadWorkerConfig({});
        expect(config.mail.driver).toBe('console');
        expect(config.whatsapp.driver).toBe('console');
    });

    it('sends for real in production, and insists on what that needs', () => {
        expect(() => loadWorkerConfig({ NODE_ENV: 'production' })).toThrow(
            /AWS_REGION[\s\S]*AISENSY_API_KEY/,
        );
        const config = loadWorkerConfig({
            NODE_ENV: 'production',
            AWS_REGION: 'ap-south-1',
            AISENSY_API_KEY: 'k',
        });
        expect(config.mail.driver).toBe('ses');
        expect(config.whatsapp.driver).toBe('aisensy');
    });

    it('refuses the console drivers in production', () => {
        expect(() =>
            loadWorkerConfig({
                NODE_ENV: 'production',
                MAIL_DRIVER: 'console',
                WHATSAPP_DRIVER: 'console',
            }),
        ).toThrow(/cannot be "console"/);
    });
});
