import { Global, Module } from '@nestjs/common';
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
    })
    .superRefine((env, ctx) => {
        const production = env.NODE_ENV === 'production';
        const mail = env.MAIL_DRIVER ?? (production ? 'ses' : 'console');
        const whatsapp =
            env.WHATSAPP_DRIVER ?? (production ? 'aisensy' : 'console');
        const need = (path: string, message: string) =>
            ctx.addIssue({ code: 'custom', path: [path], message });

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
