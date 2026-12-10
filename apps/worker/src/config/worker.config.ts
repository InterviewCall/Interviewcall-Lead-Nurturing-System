import { Global, Module } from '@nestjs/common';
import { DEV_UNSUBSCRIBE_SECRET, int, type Env } from '@app/common';
import { z } from 'zod';

export const WORKER_CONFIG = Symbol('WORKER_CONFIG');

const envSchema = z
    .object({
        NODE_ENV: z.string().default('development'),

        MAIL_DRIVER: z.enum(['ses', 'console']).optional(),
        AWS_REGION: z.string().optional(),

        WHATSAPP_DRIVER: z.enum(['aisensy', 'console']).optional(),
        AISENSY_API_KEY: z.string().optional(),
        AISENSY_API_URL: z
            .url()
            .default('https://backend.aisensy.com/campaign/t1/api'),
        AISENSY_SOURCE: z.string().default('InterviewCall lead nurture'),

        // Where the unsubscribe link in every email points, and the secret that signs it.
        PUBLIC_API_URL: z.url().optional(),
        UNSUBSCRIBE_SECRET: z.string().min(32).optional(),

        // Email that is not a nurture message, such as the welcome a new team member gets. The address must be on
        // a verified SES identity.
        SYSTEM_MAIL_FROM_EMAIL: z.email().default('admin@notification.workr.club'),
        SYSTEM_MAIL_FROM_NAME: z.string().trim().min(1).max(100).default('Nurture'),
        // Where team members sign in. Left out, the first address in ALLOWED_ORIGINS is used.
        DASHBOARD_URL: z.url().optional(),
        ALLOWED_ORIGINS: z.string().optional(),
    })
    .superRefine((env, ctx) => {
        const production = env.NODE_ENV === 'production';
        const mail = env.MAIL_DRIVER ?? (production ? 'ses' : 'console');
        const whatsapp =
            env.WHATSAPP_DRIVER ?? (production ? 'aisensy' : 'console');
        const need = (path: string, message: string) =>
            ctx.addIssue({ code: 'custom', path: [path], message });

        if (production && !env.PUBLIC_API_URL)
            need('PUBLIC_API_URL', 'is required in production');
        if (production && !env.UNSUBSCRIBE_SECRET)
            need(
                'UNSUBSCRIBE_SECRET',
                'is required in production (at least 32 characters)',
            );
        if (mail === 'ses' && !env.AWS_REGION)
            need('AWS_REGION', 'is required when MAIL_DRIVER=ses');
        if (whatsapp === 'aisensy' && !env.AISENSY_API_KEY)
            need('AISENSY_API_KEY', 'is required when WHATSAPP_DRIVER=aisensy');
        // The console drivers only print: in production that would look like sending while nothing leaves.
        if (production && mail === 'console')
            need('MAIL_DRIVER', 'cannot be "console" in production');
        if (production && whatsapp === 'console')
            need('WHATSAPP_DRIVER', 'cannot be "console" in production');
    });

export interface WorkerConfig {
    mail: { driver: 'ses' | 'console'; region: string | undefined };
    whatsapp: {
        driver: 'aisensy' | 'console';
        apiKey: string | undefined;
        apiUrl: string;
        source: string;
    };
    unsubscribe: {
        /** The public address of the API, without a trailing slash. */
        baseUrl: string;
        secret: string;
    };
    /** Email that belongs to the product itself, not to a nurture sequence. */
    systemMail: {
        from: { name: string; email: string };
        /** The page where a team member signs in. */
        loginUrl: string;
    };
}

const trimSlash = (url: string): string => url.replace(/\/+$/, '');

/** DASHBOARD_URL, else the first browser origin the API accepts, else the local dashboard. */
function dashboardUrl(env: {
    DASHBOARD_URL?: string;
    ALLOWED_ORIGINS?: string;
}): string {
    const first = (env.ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .find((origin) => URL.canParse(origin));
    return trimSlash(env.DASHBOARD_URL ?? first ?? 'http://localhost:3000');
}

/**
 * How fast each channel may send, and how many sends run at once. Read when the worker starts, because the
 * BullMQ worker options are fixed by then. SES's default limit is 14 a second (1 in the sandbox); AiSensy
 * has its own, so both are set low until someone has checked their account.
 */
export interface SendLimits {
    emailPerSecond: number;
    whatsappPerSecond: number;
    concurrency: number;
}

export function readSendLimits(env: Env = process.env): SendLimits {
    return {
        emailPerSecond: int(env, 'EMAIL_RATE_PER_SECOND', 10, 1, 500),
        whatsappPerSecond: int(env, 'WHATSAPP_RATE_PER_SECOND', 5, 1, 200),
        concurrency: int(env, 'SEND_CONCURRENCY', 5, 1, 100),
    };
}

/** Reads and checks every sending setting at once, so a bad .env fails at startup rather than on a send day. */
export function loadWorkerConfig(
    env: Record<string, string | undefined> = process.env,
): WorkerConfig {
    // An empty value in .env means "not set".
    const present = Object.fromEntries(
        Object.entries(env).filter(
            ([, value]) => value !== undefined && value !== '',
        ),
    );
    const parsed = envSchema.safeParse(present);
    if (!parsed.success) {
        const problems = parsed.error.issues.map(
            (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
        );
        throw new Error(
            `Invalid worker configuration:\n${problems.join('\n')}`,
        );
    }
    const e = parsed.data;
    const production = e.NODE_ENV === 'production';
    return {
        mail: {
            driver: e.MAIL_DRIVER ?? (production ? 'ses' : 'console'),
            region: e.AWS_REGION,
        },
        whatsapp: {
            driver: e.WHATSAPP_DRIVER ?? (production ? 'aisensy' : 'console'),
            apiKey: e.AISENSY_API_KEY,
            apiUrl: e.AISENSY_API_URL,
            source: e.AISENSY_SOURCE,
        },
        unsubscribe: {
            baseUrl: (e.PUBLIC_API_URL ?? 'http://localhost:4000').replace(
                /\/+$/,
                '',
            ),
            secret: e.UNSUBSCRIBE_SECRET ?? DEV_UNSUBSCRIBE_SECRET,
        },
        systemMail: {
            from: {
                name: e.SYSTEM_MAIL_FROM_NAME,
                email: e.SYSTEM_MAIL_FROM_EMAIL,
            },
            loginUrl: `${dashboardUrl(e)}/login`,
        },
    };
}

@Global()
@Module({
    providers: [
        { provide: WORKER_CONFIG, useFactory: () => loadWorkerConfig() },
    ],
    exports: [WORKER_CONFIG],
})
export class WorkerConfigModule {}
