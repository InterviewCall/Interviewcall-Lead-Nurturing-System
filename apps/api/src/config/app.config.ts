import { Global, Module } from '@nestjs/common';
import { bool, int, type Env } from '@app/common';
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
    };
}

@Global()
@Module({
    providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }],
    exports: [APP_CONFIG],
})
export class AppConfigModule {}
