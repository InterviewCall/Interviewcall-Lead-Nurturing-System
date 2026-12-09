import {
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseIntPipe,
    Post,
    Query,
    Req,
    Res,
    UploadedFile,
    UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
    ApiBody,
    ApiConsumes,
    ApiCookieAuth,
    ApiOperation,
    ApiProduces,
    ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IMPORT_LIMITS } from '@app/contracts';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { clientIp } from '../common/http/authenticated-request.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import {
    ApiZodBody,
    ApiZodQuery,
    ApiZodResponse,
} from '../common/zod/zod-swagger.js';
import { ZodValidationPipe } from '../common/zod/zod-validation.pipe.js';
import {
    importPageResponseSchema,
    importResponseSchema,
    importRowPageResponseSchema,
    listImportRowsQuerySchema,
    listImportsQuerySchema,
    uploadImportSchema,
    validateImportSchema,
} from './imports.schemas.js';
import { ImportsService } from './imports.service.js';
import type {
    ListImportRowsQuery,
    ListImportsQuery,
    UploadImportInput,
    ValidateImportInput,
} from './types/import-input.types.js';
import type {
    ImportResponse,
    ImportRowRecord,
    UploadedCsv,
} from './types/import.types.js';

@ApiTags('imports')
@ApiCookieAuth()
@Controller('imports')
export class ImportsController {
    constructor(private readonly imports: ImportsService) {}

    @Post()
    @Throttle({ default: { limit: 20, ttl: 60_000 } })
    @UseInterceptors(
        FileInterceptor('file', {
            limits: {
                fileSize: IMPORT_LIMITS.maxBytes,
                files: 1,
                fields: 4,
                parts: 6,
            },
        }),
    )
    @ApiOperation({
        summary:
            'Step 1. Upload a CSV and say where the leads came from. The file is read, not yet checked.',
    })
    @ApiConsumes('multipart/form-data')
    @ApiBody({
        schema: {
            type: 'object',
            required: ['file', 'sourceId'],
            properties: {
                file: { type: 'string', format: 'binary' },
                sourceId: { type: 'integer' },
            },
        },
    })
    @ApiZodResponse(201, importResponseSchema)
    upload(
        @UploadedFile() file: UploadedCsv | undefined,
        @Body(new ZodValidationPipe(uploadImportSchema)) dto: UploadImportInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<ImportResponse> {
        return this.imports.upload(file, dto, actor, clientIp(req));
    }

    @Get()
    @ApiOperation({ summary: 'Past and current uploads, newest first' })
    @ApiZodQuery(listImportsQuerySchema)
    @ApiZodResponse(200, importPageResponseSchema)
    list(
        @Query(new ZodValidationPipe(listImportsQuerySchema))
        query: ListImportsQuery,
    ): Promise<Page<ImportResponse>> {
        return this.imports.list(query);
    }

    @Get(':id')
    @ApiOperation({
        summary:
            'Where an upload stands, with its mapping, counts and first rows',
    })
    @ApiZodResponse(200, importResponseSchema)
    get(@Param('id', ParseIntPipe) id: number): Promise<ImportResponse> {
        return this.imports.get(id);
    }

    @Get(':id/rows')
    @ApiOperation({
        summary: 'The rows of an upload, with what became of each',
    })
    @ApiZodQuery(listImportRowsQuerySchema)
    @ApiZodResponse(200, importRowPageResponseSchema)
    rows(
        @Param('id', ParseIntPipe) id: number,
        @Query(new ZodValidationPipe(listImportRowsQuerySchema))
        query: ListImportRowsQuery,
    ): Promise<Page<ImportRowRecord>> {
        return this.imports.rows(id, query);
    }

    @Post(':id/validate')
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary:
            'Step 2. Set where each column goes and have the worker check every row. Can be repeated with another mapping until the counts look right.',
    })
    @ApiZodBody(validateImportSchema)
    @ApiZodResponse(202, importResponseSchema)
    validate(
        @Param('id', ParseIntPipe) id: number,
        @Body(new ZodValidationPipe(validateImportSchema))
        dto: ValidateImportInput,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<ImportResponse> {
        return this.imports.check(id, dto, actor, clientIp(req));
    }

    @Get(':id/errors.csv')
    @ApiOperation({
        summary: 'The rejected rows with the reason for each, as a CSV',
    })
    @ApiProduces('text/csv')
    async errors(
        @Param('id', ParseIntPipe) id: number,
        @Res({ passthrough: true }) res: Response,
    ): Promise<string> {
        const file = await this.imports.errorFile(id);
        res.set({
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${file.fileName}"`,
            'Cache-Control': 'no-store',
        });
        return file.body;
    }

    @Post(':id/confirm')
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary:
            'Step 3. Save the leads the check accepted. Runs are started separately.',
    })
    @ApiZodResponse(202, importResponseSchema)
    confirm(
        @Param('id', ParseIntPipe) id: number,
        @CurrentUser() actor: AuthUser,
        @Req() req: Request,
    ): Promise<ImportResponse> {
        return this.imports.confirm(id, actor, clientIp(req));
    }
}
