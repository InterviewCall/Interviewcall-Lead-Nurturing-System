import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator.js';
import {
    SesWebhookService,
    type SesWebhookResult,
} from './ses-webhook.service.js';

// Reports arrive in bursts, one request each, from AWS addresses. The signature is what keeps strangers out,
// and a rate limit here would drop real reports.
@ApiTags('webhooks')
@Public()
@SkipThrottle()
@Controller('webhooks/ses')
export class SesWebhookController {
    constructor(private readonly ses: SesWebhookService) {}

    @Post()
    @HttpCode(200)
    @ApiOperation({
        summary:
            'Amazon SNS delivers SES reports here: sent, delivered, bounced, complained, opened, clicked. Signed by AWS.',
    })
    async receive(@Body() body: unknown): Promise<{ result: SesWebhookResult }> {
        return { result: await this.ses.handle(body) };
    }
}
