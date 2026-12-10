import {
    Body,
    Controller,
    Get,
    HttpCode,
    Param,
    ParseIntPipe,
    Post,
    Req,
    Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@app/prisma';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import { ApiZodBody, ApiZodResponse } from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import {
    previewTemplateSchema,
    senderProfileListResponseSchema,
    sequenceListResponseSchema,
    templateListResponseSchema,
    templatePreviewResponseSchema,
    templateResponseSchema,
    testSendResponseSchema,
    testSendSchema,
} from './sequences.schemas.js';
import { SequencesService } from './sequences.service.js';
import type {
    PreviewTemplateInput,
    SenderProfileRecord,
    SequenceRecord,
    TemplateContent,
    TemplatePreview,
    TemplateRecord,
    TestSendInput,
    TestSendOutcome,
} from './types/sequence.types.js';

@ApiTags('sequences')
@ApiCookieAuth()
@Controller('sequences')
export class SequencesController {
    constructor(private readonly sequences: SequencesService) {}

    @Get()
    @ApiOperation({
        summary:
            'Sequences with their steps: which template goes out on which day',
    })
    @ApiZodResponse(200, sequenceListResponseSchema)
    list(): Promise<SequenceRecord[]> {
        return this.sequences.sequences();
    }
}

@ApiTags('sequences')
@ApiCookieAuth()
@Controller('sender-profiles')
export class SenderProfilesController {
    constructor(private readonly sequences: SequencesService) {}

    @Get()
    @ApiOperation({ summary: 'The From lines a run can send with' })
    @ApiZodResponse(200, senderProfileListResponseSchema)
    list(): Promise<SenderProfileRecord[]> {
        return this.sequences.senderProfiles();
    }
}

@ApiTags('sequences')
@ApiCookieAuth()
@Controller('templates')
export class TemplatesController {
    constructor(private readonly sequences: SequencesService) {}

    @Get()
    @ApiOperation({ summary: 'Templates, without their bodies' })
    @ApiZodResponse(200, templateListResponseSchema)
    list(): Promise<TemplateRecord[]> {
        return this.sequences.templates();
    }

    @Get(':id')
    @ApiOperation({ summary: 'One template, with its subject and body' })
    @ApiZodResponse(200, templateResponseSchema)
    get(@Param('id', ParseIntPipe) id: number): Promise<TemplateContent> {
        return this.sequences.template(id);
    }

    @Post(':id/preview')
    @HttpCode(200)
    @ApiOperation({
        summary:
            'The template filled in for an imaginary lead. Nothing is sent.',
    })
    @ApiZodBody(previewTemplateSchema)
    @ApiZodResponse(200, templatePreviewResponseSchema)
    preview(
        @Param('id', ParseIntPipe) id: number,
        @Body(new ZodValidationPipe(previewTemplateSchema))
        dto: PreviewTemplateInput,
    ): Promise<TemplatePreview> {
        return this.sequences.preview(id, dto);
    }

    @Post(':id/test-send')
    @Roles(UserRole.ADMIN)
    @ApiOperation({
        summary:
            'Send the template to one address, as a lead would get it. It goes through the real provider, marked as a test, and is not part of any run.',
    })
    @ApiZodBody(testSendSchema)
    @ApiZodResponse(200, testSendResponseSchema, 'Sent')
    @ApiZodResponse(202, testSendResponseSchema, 'Queued; not picked up yet')
    async testSend(
        @Param('id', ParseIntPipe) id: number,
        @Body(new ZodValidationPipe(testSendSchema)) dto: TestSendInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
        @Res({ passthrough: true }) res: Response,
    ): Promise<TestSendOutcome> {
        const outcome = await this.sequences.testSend(
            id,
            dto,
            actor,
            clientIp(req),
        );
        res.status(outcome.status === 'sent' ? 200 : 202);
        return outcome;
    }
}
