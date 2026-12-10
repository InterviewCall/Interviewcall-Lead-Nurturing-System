import { Global, Module } from '@nestjs/common';
import { bool, DEV_UNSUBSCRIBE_SECRET, int, type Env } from '@app/common';
import type { AppConfig } from './types/app-config.types.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: Env = process.env): AppConfig {
    const nodeEnv = env.NODE_ENV ?? 'development';
    const isProduction = nodeEnv === 'production';

    const sameSite = env.COOKIE_SAMESITE || 'lax';
    if (sameSite !== 'lax' && sameSite !== 'strict') {
        throw new Error(
            `COOKIE_SAMESITE must be "lax" or "strict", got: ${sameSite}`,
        );
    }

    const allowedOrigins = (env.ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter(Boolean);
    if (isProduction && allowedOrigins.length === 0) {
        throw new Error(
            'ALLOWED_ORIGINS must list the frontend origins in production',
        );
    }

    const unsubscribeSecret = env.UNSUBSCRIBE_SECRET || undefined;
    if (isProduction && !unsubscribeSecret)
        throw new Error(
            'UNSUBSCRIBE_SECRET is required in production (at least 32 characters)',
        );
    if (unsubscribeSecret && unsubscribeSecret.length < 32)
        throw new Error('UNSUBSCRIBE_SECRET must be at least 32 characters');

    const sesTopicArn = env.MAIL_EVENTS_TOPIC_ARN?.trim() || undefined;
    if (
        sesTopicArn &&
        !/^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(
            sesTopicArn,
        )
    )
        throw new Error(
            'MAIL_EVENTS_TOPIC_ARN must be the ARN of an SNS topic, like arn:aws:sns:ap-south-1:123456789012:ses-events',
        );
    const aisensySecret = env.AISENSY_WEBHOOK_SECRET?.trim() || undefined;
    if (aisensySecret && aisensySecret.length < 16)
        throw new Error('AISENSY_WEBHOOK_SECRET must be at least 16 characters');

    const alertWebhookUrl = env.ALERT_WEBHOOK_URL?.trim() || undefined;
    if (alertWebhookUrl) {
        let url: URL | undefined;
        try {
            url = new URL(alertWebhookUrl);
        } catch {
            // reported below
        }
        if (
            !url ||
            !(url.protocol === 'https:' || (!isProduction && url.protocol === 'http:'))
        )
            throw new Error(
                'ALERT_WEBHOOK_URL must be an https:// address, such as a Slack incoming webhook',
            );
    }

    return {
        nodeEnv,
        isProduction,
        port: int(env, 'PORT', 4000, 1, 65535),
        trustProxyHops: int(env, 'TRUST_PROXY_HOPS', 0, 0, 10),
        allowedOrigins,
        swaggerEnabled: bool(env, 'SWAGGER_ENABLED', !isProduction),
        cookie: {
            name: env.SESSION_COOKIE_NAME || 'lns_session',
            secure: bool(env, 'COOKIE_SECURE', isProduction),
            sameSite,
            domain: env.COOKIE_DOMAIN || undefined,
        },
        session: {
            idleMinutes: int(env, 'SESSION_IDLE_MINUTES', 480, 5, 60 * 24 * 30),
            absoluteDays: int(env, 'SESSION_ABSOLUTE_DAYS', 7, 1, 90),
            touchIntervalMinutes: int(
                env,
                'SESSION_TOUCH_INTERVAL_MINUTES',
                5,
                1,
                60,
            ),
        },
        webhooks: { sesTopicArn, aisensySecret },
        alerts: {
            webhookUrl: alertWebhookUrl,
            checkMinutes: int(env, 'ALERT_CHECK_MINUTES', 5, 1, 60),
        },
        unsubscribe: { secret: unsubscribeSecret ?? DEV_UNSUBSCRIBE_SECRET },
    };
}

@Global()
@Module({
    providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }],
    exports: [APP_CONFIG],
})
export class AppConfigModule {}
