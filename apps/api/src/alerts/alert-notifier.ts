import {
    Inject,
    Injectable,
    Logger,
    type OnModuleDestroy,
    type OnModuleInit,
} from '@nestjs/common';
import { REDIS, REDIS_CONFIG, type RedisConfig } from '@app/common';
import type { Redis } from 'ioredis';
import { APP_CONFIG } from '../config/app.config.js';
import type { AppConfig } from '../config/types/app-config.types.js';
import { ALERT_KEYS } from './alert-rules.js';
import { AlertsService } from './alerts.service.js';
import type { Alert } from './types/alert.types.js';

/** An alert that stays is mentioned again after this long, so a problem nobody answered is not forgotten. */
const REMIND_AFTER_SECONDS = 6 * 3600;

/** What goes to the webhook. Both field names are sent, because Slack reads one and Discord the other. */
export function alertMessage(alerts: Alert[]): { text: string; content: string } {
    const icon = { critical: '🔴', warning: '🟠', info: '🔵' } as const;
    const text = [
        'Lead Nurturing System needs attention',
        ...alerts.map((a) => `${icon[a.severity]} ${a.title}: ${a.detail}`),
    ].join('\n');
    return { text, content: text };
}

/**
 * When a webhook is set, looks for problems every few minutes and posts the new ones. The API does this, not
 * the worker, because the worker is the thing that may be down.
 */
@Injectable()
export class AlertNotifier implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(AlertNotifier.name);
    private timer: NodeJS.Timeout | undefined;

    constructor(
        private readonly alerts: AlertsService,
        @Inject(REDIS) private readonly redis: Redis,
        @Inject(REDIS_CONFIG) private readonly redisConfig: RedisConfig,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    onModuleInit(): void {
        if (!this.config.alerts.webhookUrl) return;
        this.timer = setInterval(
            () => void this.check(),
            this.config.alerts.checkMinutes * 60_000,
        );
        this.timer.unref();
        this.logger.log(
            `Alerts are posted to the webhook, checked every ${this.config.alerts.checkMinutes} minutes`,
        );
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    private noteKey = (key: string): string =>
        `${this.redisConfig.prefix}:alert:${key}`;

    /** One pass. Never throws: a failed check is tried again at the next one. */
    async check(): Promise<{ posted: Alert[] }> {
        try {
            const active = (await this.alerts.current()).filter(
                (alert) => alert.severity !== 'info',
            );
            const activeKeys = new Set(active.map((alert) => alert.key));

            // A problem that has cleared can be announced again if it comes back.
            const cleared = ALERT_KEYS.filter((key) => !activeKeys.has(key));
            if (cleared.length > 0)
                await this.redis.del(...cleared.map(this.noteKey));

            const fresh: Alert[] = [];
            for (const alert of active) {
                const isNew = await this.redis.set(
                    this.noteKey(alert.key),
                    '1',
                    'EX',
                    REMIND_AFTER_SECONDS,
                    'NX',
                );
                if (isNew === 'OK') fresh.push(alert);
            }
            if (fresh.length > 0) {
                try {
                    await this.post(fresh);
                } catch (error) {
                    // Nobody was told, so these must not count as told: the next check tries again.
                    await this.redis.del(...fresh.map((a) => this.noteKey(a.key)));
                    throw error;
                }
            }
            return { posted: fresh };
        } catch (error) {
            this.logger.error(`Alert check failed: ${(error as Error).message}`);
            return { posted: [] };
        }
    }

    private async post(alerts: Alert[]): Promise<void> {
        const url = this.config.alerts.webhookUrl;
        if (!url) return;
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(alertMessage(alerts)),
            signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok)
            throw new Error(`The alert webhook answered ${response.status}`);
    }
}
