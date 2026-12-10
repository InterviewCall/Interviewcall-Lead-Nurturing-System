import { loadWorkerConfig, readSendLimits } from './worker.config.js';

const production = {
    NODE_ENV: 'production',
    AWS_REGION: 'ap-south-1',
    AISENSY_API_KEY: 'k',
    PUBLIC_API_URL: 'https://api.example.com/',
    UNSUBSCRIBE_SECRET: 'x'.repeat(32),
};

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
        const config = loadWorkerConfig(production);
        expect(config.mail.driver).toBe('ses');
        expect(config.whatsapp.driver).toBe('aisensy');
    });

    it('needs a public address and a signing secret for unsubscribe links in production', () => {
        expect(() =>
            loadWorkerConfig({
                ...production,
                PUBLIC_API_URL: '',
                UNSUBSCRIBE_SECRET: '',
            }),
        ).toThrow(/PUBLIC_API_URL[\s\S]*UNSUBSCRIBE_SECRET/);
        expect(() =>
            loadWorkerConfig({ ...production, UNSUBSCRIBE_SECRET: 'short' }),
        ).toThrow(/UNSUBSCRIBE_SECRET/);
    });

    it('trims the slash from the public address', () => {
        expect(loadWorkerConfig(production).unsubscribe.baseUrl).toBe(
            'https://api.example.com',
        );
        expect(loadWorkerConfig({}).unsubscribe.baseUrl).toBe(
            'http://localhost:4000',
        );
    });

    it('sends system email from an address on the WorkR notification domain, unless told otherwise', () => {
        expect(loadWorkerConfig({}).systemMail.from).toEqual({
            name: 'Nurture',
            email: 'admin@notification.workr.club',
        });
        expect(
            loadWorkerConfig({
                SYSTEM_MAIL_FROM_EMAIL: 'team@notification.workr.club',
                SYSTEM_MAIL_FROM_NAME: 'Nurture team',
            }).systemMail.from,
        ).toEqual({
            name: 'Nurture team',
            email: 'team@notification.workr.club',
        });
        expect(() =>
            loadWorkerConfig({ SYSTEM_MAIL_FROM_EMAIL: 'not an address' }),
        ).toThrow(/SYSTEM_MAIL_FROM_EMAIL/);
    });

    it('points team members at the dashboard: DASHBOARD_URL, else the first allowed origin, else local', () => {
        expect(loadWorkerConfig({}).systemMail.loginUrl).toBe(
            'http://localhost:3000/login',
        );
        expect(
            loadWorkerConfig({
                ALLOWED_ORIGINS: ' https://app.example.com/ , https://other.example.com',
            }).systemMail.loginUrl,
        ).toBe('https://app.example.com/login');
        expect(
            loadWorkerConfig({
                ALLOWED_ORIGINS: 'https://api.example.com',
                DASHBOARD_URL: 'https://dash.example.com/',
            }).systemMail.loginUrl,
        ).toBe('https://dash.example.com/login');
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

describe('readSendLimits', () => {
    it('has safe defaults', () => {
        expect(readSendLimits({})).toEqual({
            emailPerSecond: 10,
            whatsappPerSecond: 5,
            concurrency: 5,
        });
    });

    it('reads overrides and refuses nonsense', () => {
        expect(
            readSendLimits({ EMAIL_RATE_PER_SECOND: '14' }).emailPerSecond,
        ).toBe(14);
        expect(() => readSendLimits({ SEND_CONCURRENCY: '0' })).toThrow(
            /SEND_CONCURRENCY/,
        );
    });
});
