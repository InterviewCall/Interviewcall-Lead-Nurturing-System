export interface AppConfig {
    nodeEnv: string;
    isProduction: boolean;
    port: number;
    /** Number of reverse proxies in front of the API (Next rewrite, load balancer). */
    trustProxyHops: number;
    /** Browser origins allowed to send state-changing requests. */
    allowedOrigins: string[];
    swaggerEnabled: boolean;
    cookie: {
        name: string;
        secure: boolean;
        sameSite: 'lax' | 'strict';
        domain: string | undefined;
    };
    session: {
        /** Sliding idle timeout. */
        idleMinutes: number;
        /** Hard cap from login, however active the user is. */
        absoluteDays: number;
        /** lastSeenAt/expiresAt are written at most this often. */
        touchIntervalMinutes: number;
    };
    /** What the providers call: where, and how the API knows it is really them. */
    webhooks: {
        /** The SNS topic SES publishes to. The SES webhook accepts nothing else, and is off until this is set. */
        sesTopicArn: string | undefined;
        /** A secret AiSensy's webhook must present. The AiSensy webhook is off until this is set. */
        aisensySecret: string | undefined;
    };
    alerts: {
        /** Where to post when something needs attention (Slack or Discord style). Off until this is set. */
        webhookUrl: string | undefined;
        /** How often the problems are looked for, when a webhook is set. */
        checkMinutes: number;
    };
    unsubscribe: {
        /** Signs the link in every email; the worker uses the same one. */
        secret: string;
    };
}
