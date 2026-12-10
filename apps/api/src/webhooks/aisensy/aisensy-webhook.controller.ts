import { timingSafeEqual } from 'node:crypto';
import {
    Body,
    Controller,
    ForbiddenException,
    Headers,
    HttpCode,
    Inject,
    Post,
    Query,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator.js';
import { APP_CONFIG } from '../../config/app.config.js';
import type { AppConfig } from '../../config/types/app-config.types.js';
import { ProviderEventQueue } from '../provider-event.queue.js';
import { readAisensyEvents } from './aisensy-event.js';

const sameSecret = (given: string | undefined, expected: string): boolean => {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
};

/** The secret may come as a header, or as ?secret= for a provider that can only be given an address. */
const presented = (
    header: string | undefined,
    bearer: string | undefined,
    query: string | undefined,
): string | undefined =>
    header ?? bearer?.replace(/^Bearer\s+/i, '') ?? query;

@ApiTags('webhooks')
@Public()
@SkipThrottle()
@Controller('webhooks/aisensy')
export class AisensyWebhookController {
    constructor(
        @Inject(APP_CONFIG) private readonly config: AppConfig,
        private readonly queue: ProviderEventQueue,
    ) {}

    @Post()
    @HttpCode(200)
    @ApiOperation({
        summary:
            'AiSensy reports WhatsApp message status here: sent, delivered, read, failed. Needs the shared secret.',
    })
    async receive(
        @Body() body: unknown,
        @Headers('x-webhook-secret') header: string | undefined,
        @Headers('authorization') bearer: string | undefined,
        @Query('secret') query: string | undefined,
    ): Promise<{ received: number }> {
        const secret = this.config.webhooks.aisensySecret;
        if (!secret)
            throw new ServiceUnavailableException(
                'The AiSensy webhook is not set up: AISENSY_WEBHOOK_SECRET is empty',
            );
        if (!sameSecret(presented(header, bearer, query), secret))
            throw new ForbiddenException('Wrong or missing secret');

        // An answer of 200 even when the post is about something we do not track (an incoming reply, a template
        // approval), or AiSensy would send it again and again.
        const events = readAisensyEvents(body);
        for (const event of events) await this.queue.enqueue(event);
        return { received: events.length };
    }
}
