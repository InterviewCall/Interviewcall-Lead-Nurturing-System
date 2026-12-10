import { loadConfig } from './app.config.js';

describe('loadConfig', () => {
    it('defaults to safe development values', () => {
        const config = loadConfig({});
        expect(config.isProduction).toBe(false);
        expect(config.port).toBe(4000);
        expect(config.cookie).toMatchObject({
            name: 'lns_session',
            secure: false,
            sameSite: 'lax',
        });
        expect(config.session).toEqual({
            idleMinutes: 480,
            absoluteDays: 7,
            touchIntervalMinutes: 5,
        });
        expect(config.swaggerEnabled).toBe(true);
    });

    it('turns on secure cookies and turns off swagger in production', () => {
        const config = loadConfig({
            NODE_ENV: 'production',
            ALLOWED_ORIGINS: 'https://a.example/, https://b.example',
            UNSUBSCRIBE_SECRET: 'x'.repeat(32),
        });
        expect(config.cookie.secure).toBe(true);
        expect(config.swaggerEnabled).toBe(false);
        expect(config.allowedOrigins).toEqual([
            'https://a.example',
            'https://b.example',
        ]);
    });

    it('refuses to start in production without allowed origins', () => {
        expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(
            /ALLOWED_ORIGINS/,
        );
    });

    it('rejects bad numbers and flags instead of guessing', () => {
        expect(() => loadConfig({ SESSION_IDLE_MINUTES: 'soon' })).toThrow(
            /SESSION_IDLE_MINUTES/,
        );
        expect(() => loadConfig({ COOKIE_SECURE: 'yes' })).toThrow(
            /COOKIE_SECURE/,
        );
        expect(() => loadConfig({ COOKIE_SAMESITE: 'none' })).toThrow(
            /COOKIE_SAMESITE/,
        );
    });

    describe('alerts', () => {
        it('is quiet until a webhook is set, and then checks every 5 minutes', () => {
            expect(loadConfig({}).alerts).toEqual({
                webhookUrl: undefined,
                checkMinutes: 5,
            });
            const config = loadConfig({
                ALERT_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/x',
                ALERT_CHECK_MINUTES: '2',
            });
            expect(config.alerts).toEqual({
                webhookUrl: 'https://hooks.slack.com/services/T/B/x',
                checkMinutes: 2,
            });
        });

        it('wants an https address, and allows plain http only outside production', () => {
            expect(() => loadConfig({ ALERT_WEBHOOK_URL: 'not a url' })).toThrow(
                /ALERT_WEBHOOK_URL/,
            );
            expect(() =>
                loadConfig({ ALERT_WEBHOOK_URL: 'ftp://example.com/x' }),
            ).toThrow(/ALERT_WEBHOOK_URL/);
            expect(
                loadConfig({ ALERT_WEBHOOK_URL: 'http://localhost:9999/hook' })
                    .alerts.webhookUrl,
            ).toBe('http://localhost:9999/hook');
            expect(() =>
                loadConfig({
                    NODE_ENV: 'production',
                    ALLOWED_ORIGINS: 'https://a.example',
                    UNSUBSCRIBE_SECRET: 'x'.repeat(32),
                    ALERT_WEBHOOK_URL: 'http://example.com/hook',
                }),
            ).toThrow(/ALERT_WEBHOOK_URL/);
        });
    });

    describe('unsubscribe and webhooks', () => {
        it('uses a development secret outside production, and no webhooks until they are set up', () => {
            const config = loadConfig({});
            expect(config.unsubscribe.secret.length).toBeGreaterThanOrEqual(32);
            expect(config.webhooks).toEqual({
                sesTopicArn: undefined,
                aisensySecret: undefined,
            });
        });

        it('refuses to start in production without an unsubscribe secret', () => {
            expect(() =>
                loadConfig({
                    NODE_ENV: 'production',
                    ALLOWED_ORIGINS: 'https://a.example',
                }),
            ).toThrow(/UNSUBSCRIBE_SECRET/);
        });

        it('refuses a short unsubscribe secret', () => {
            expect(() => loadConfig({ UNSUBSCRIBE_SECRET: 'short' })).toThrow(
                /UNSUBSCRIBE_SECRET/,
            );
        });

        it('reads the SES topic and the AiSensy secret', () => {
            const config = loadConfig({
                MAIL_EVENTS_TOPIC_ARN:
                    'arn:aws:sns:ap-south-1:123456789012:ses-events',
                AISENSY_WEBHOOK_SECRET: 'a-long-enough-secret',
            });
            expect(config.webhooks).toEqual({
                sesTopicArn: 'arn:aws:sns:ap-south-1:123456789012:ses-events',
                aisensySecret: 'a-long-enough-secret',
            });
        });

        it('refuses a topic that is not an SNS ARN, and a short AiSensy secret', () => {
            expect(() =>
                loadConfig({ MAIL_EVENTS_TOPIC_ARN: 'ses-events' }),
            ).toThrow(/MAIL_EVENTS_TOPIC_ARN/);
            expect(() =>
                loadConfig({ AISENSY_WEBHOOK_SECRET: 'short' }),
            ).toThrow(/AISENSY_WEBHOOK_SECRET/);
        });
    });
});
