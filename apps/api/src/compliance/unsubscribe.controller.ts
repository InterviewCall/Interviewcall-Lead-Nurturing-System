import {
    Controller,
    Get,
    HttpCode,
    Param,
    Post,
    Req,
    Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import {
    confirmPage,
    donePage,
    invalidPage,
    testPage,
} from './unsubscribe-page.js';
import { UnsubscribeService, type UnsubscribeView } from './unsubscribe.service.js';

@ApiExcludeController()
@Public()
// Open to the whole internet and cheap to call, so a lower limit than the staff routes.
@Throttle({ default: { limit: 30, ttl: 60_000 } })
@Controller('u')
export class UnsubscribeController {
    constructor(private readonly unsubscribes: UnsubscribeService) {}

    /**
     * Opening the link changes nothing. Mail scanners and link previews open every link in a message, and one of
     * them must not unsubscribe the reader.
     */
    @Get(':token')
    async confirm(
        @Param('token') token: string,
        @Req() req: Request,
        @Res({ passthrough: true }) res: Response,
    ): Promise<string> {
        const view = await this.unsubscribes.look(token);
        return render(view, res, `${req.baseUrl}${req.path}`);
    }

    /**
     * Does it. This is both the button on the page and the one-click request that Gmail and Apple Mail send
     * (RFC 8058: a POST with List-Unsubscribe=One-Click), which is why it needs no confirmation of its own.
     */
    @Post(':token')
    @HttpCode(200)
    async unsubscribe(
        @Param('token') token: string,
        @Req() req: Request,
        @Res({ passthrough: true }) res: Response,
    ): Promise<string> {
        const view = await this.unsubscribes.unsubscribe(token, clientIp(req));
        return render(view, res, `${req.baseUrl}${req.path}`);
    }
}

function render(view: UnsubscribeView, res: Response, action: string): string {
    // Never cached or indexed: each page is about one person's address.
    res.set({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
    });
    switch (view.kind) {
        case 'invalid':
            res.status(404);
            return invalidPage();
        case 'test':
            return testPage();
        case 'done':
            return donePage(view.maskedEmail);
        case 'ready':
            return view.alreadyDone
                ? donePage(view.maskedEmail)
                : confirmPage(view.maskedEmail, action);
    }
}
