import { InjectQueue } from '@nestjs/bullmq';
import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { mappingProblems, suggestMapping, unmappedRequired } from '@app/common';
import {
    IMPORT_OVERFLOW_KEY,
    JOBS,
    QUEUES,
    type ConfirmImportJob,
    type ValidateImportJob,
} from '@app/contracts';
import { ImportStatus } from '@app/prisma';
import type { Queue } from 'bullmq';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import { LeadSourceRepository } from '../lead-sources/lead-source.repository.js';
import { CsvFileError, parseCsv } from './csv/parse-csv.js';
import { toCsv } from '../common/csv/write-csv.js';
import { ImportRepository } from './import.repository.js';
import type {
    ListImportRowsQuery,
    ListImportsQuery,
    UploadImportInput,
    ValidateImportInput,
} from './types/import-input.types.js';
import type {
    ImportRecord,
    ImportResponse,
    ImportRowRecord,
    UploadedCsv,
} from './types/import.types.js';

const PREVIEW_ROWS = 5;

/** The same body the validation pipe sends, so a form handles both the same way. */
function validationFailed(errors: { path: string; message: string }[]) {
    return new BadRequestException({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        errors,
    });
}

/** What the person called the file, safe to store and to show: no folders, no control characters. */
export function safeFileName(name: string): string {
    const base = (name.split(/[\\/]/).pop() ?? '')
        .replace(/\p{Cc}/gu, '')
        .trim()
        .slice(0, 255);
    return base || 'leads.csv';
}

/** A name for the download that every operating system accepts. */
function downloadName(fileName: string): string {
    const stem = fileName.replace(/\.[^.]*$/, '') || 'leads';
    return `${stem.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)}-errors.csv`;
}

export function toImportResponse(
    record: ImportRecord,
    preview?: ImportResponse['preview'],
): ImportResponse {
    return {
        ...record,
        missingRequired: unmappedRequired(record.mapping),
        ...(preview && { preview }),
    };
}

@Injectable()
export class ImportsService {
    private readonly logger = new Logger(ImportsService.name);

    constructor(
        private readonly imports: ImportRepository,
        private readonly sources: LeadSourceRepository,
        private readonly audit: AuditService,
        @InjectQueue(QUEUES.import) private readonly queue: Queue,
    ) {}

    /** Reads the file and keeps its rows. Nothing is checked or saved as a lead yet. */
    async upload(
        file: UploadedCsv | undefined,
        dto: UploadImportInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<ImportResponse> {
        if (!file) {
            throw validationFailed([
                {
                    path: 'file',
                    message: 'Attach a CSV file in the "file" field',
                },
            ]);
        }
        const source = await this.sources.findActiveById(dto.sourceId);
        if (!source) {
            throw validationFailed([
                { path: 'sourceId', message: 'Choose one of the lead sources' },
            ]);
        }

        let parsed;
        try {
            parsed = parseCsv(file.buffer);
        } catch (error) {
            if (error instanceof CsvFileError) {
                throw new BadRequestException({
                    statusCode: 400,
                    code: 'INVALID_CSV',
                    message: error.message,
                });
            }
            throw error;
        }

        const fileName = safeFileName(file.originalname);
        const created = await this.imports.create({
            fileName,
            sourceId: source.id,
            uploadedById: actor.id,
            mapping: suggestMapping(parsed.headers),
            rows: parsed.rows,
        });
        await this.audit.record({
            userId: actor.id,
            action: 'import.upload',
            entity: 'import',
            entityId: created.id,
            detail: { fileName, rows: parsed.rows.length, sourceId: source.id },
            ip,
        });
        this.logger.log(
            `Import ${created.id} uploaded by user ${actor.id}: ${parsed.rows.length} rows`,
        );
        return toImportResponse(created, parsed.rows.slice(0, PREVIEW_ROWS));
    }

    async list(query: ListImportsQuery): Promise<Page<ImportResponse>> {
        const { items, total } = await this.imports.findPage({
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
        });
        return {
            items: items.map((record) => toImportResponse(record)),
            total,
            page: query.page,
            pageSize: query.pageSize,
        };
    }

    async get(id: number): Promise<ImportResponse> {
        const record = await this.find(id);
        return toImportResponse(
            record,
            await this.imports.preview(id, PREVIEW_ROWS),
        );
    }

    async rows(
        id: number,
        query: ListImportRowsQuery,
    ): Promise<Page<ImportRowRecord>> {
        await this.find(id);
        const { items, total } = await this.imports.rowsPage(
            id,
            { outcome: query.outcome, withNotes: query.withNotes },
            { skip: (query.page - 1) * query.pageSize, take: query.pageSize },
        );
        return { items, total, page: query.page, pageSize: query.pageSize };
    }

    /** Sets where each column goes and asks the worker to check every row. May be done again with another mapping. */
    async check(
        id: number,
        dto: ValidateImportInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<ImportResponse> {
        const record = await this.find(id);
        const mapping = dto.mapping ?? record.mapping;
        const problems = mappingProblems(
            mapping,
            record.mapping.map((column) => column.header),
        );
        if (problems.length > 0) {
            throw validationFailed(
                problems.map((message) => ({ path: 'mapping', message })),
            );
        }

        const claimed = await this.imports.claim(
            id,
            [ImportStatus.UPLOADED, ImportStatus.READY, ImportStatus.FAILED],
            ImportStatus.VALIDATING,
            { mapping },
        );
        if (!claimed) throw this.notAllowed(await this.find(id), 'be checked');

        const job: ValidateImportJob = { batchId: id };
        await this.enqueue(id, JOBS.validateImport, job);
        await this.audit.record({
            userId: actor.id,
            action: 'import.check',
            entity: 'import',
            entityId: id,
            ip,
        });
        return toImportResponse(await this.find(id));
    }

    /** After the counts have been seen: asks the worker to save the leads. */
    async confirm(
        id: number,
        actor: AuthUser,
        ip: string | null,
    ): Promise<ImportResponse> {
        const record = await this.find(id);
        if (record.status !== ImportStatus.READY)
            throw this.notAllowed(record, 'be confirmed');
        const summary = record.summary;
        if (!summary || summary.new + summary.update === 0) {
            throw new BadRequestException(
                'There is nothing to save: every row was rejected, merged into another row or is already in a run',
            );
        }

        const claimed = await this.imports.claim(
            id,
            [ImportStatus.READY],
            ImportStatus.CONFIRMING,
        );
        if (!claimed)
            throw this.notAllowed(await this.find(id), 'be confirmed');

        const job: ConfirmImportJob = { batchId: id, confirmedById: actor.id };
        await this.enqueue(id, JOBS.confirmImport, job);
        await this.audit.record({
            userId: actor.id,
            action: 'import.confirm',
            entity: 'import',
            entityId: id,
            detail: summary,
            ip,
        });
        return toImportResponse(await this.find(id));
    }

    /** The rejected rows with the reason for each, in the layout of the person's own file. */
    async errorFile(id: number): Promise<{ fileName: string; body: string }> {
        const record = await this.find(id);
        const checked: ImportStatus[] = [
            ImportStatus.READY,
            ImportStatus.CONFIRMING,
            ImportStatus.CONFIRMED,
        ];
        if (!checked.includes(record.status)) {
            throw new ConflictException(
                'The rows have not been checked yet, so there is no error file',
            );
        }

        const rejected = await this.imports.rejectedRows(id);
        const headers = record.mapping.map((column) => column.header);
        const hasOverflow = rejected.some(
            (row) => row.raw[IMPORT_OVERFLOW_KEY],
        );
        const table = [
            [
                'Row',
                'Problem',
                ...headers,
                ...(hasOverflow ? ['Extra cells'] : []),
            ],
            ...rejected.map((row) => [
                String(row.rowNumber),
                row.note ?? '',
                ...headers.map((header) => row.raw[header] ?? ''),
                ...(hasOverflow ? [row.raw[IMPORT_OVERFLOW_KEY] ?? ''] : []),
            ]),
        ];
        return { fileName: downloadName(record.fileName), body: toCsv(table) };
    }

    private async find(id: number): Promise<ImportRecord> {
        const record = await this.imports.findById(id);
        if (!record) throw new NotFoundException('Import not found');
        return record;
    }

    private notAllowed(
        record: ImportRecord,
        action: string,
    ): ConflictException {
        const why: Record<ImportStatus, string> = {
            UPLOADED: 'has not been checked yet',
            VALIDATING: 'is being checked right now',
            READY: 'is waiting for confirmation',
            CONFIRMING: 'is being saved right now',
            CONFIRMED: 'was already saved',
            FAILED: 'failed; check it again',
        };
        return new ConflictException(
            `This import ${why[record.status]}, so it cannot ${action}`,
        );
    }

    /** Hands the work to the worker. If the queue is down the batch goes to FAILED so the person can try again. */
    private async enqueue(
        id: number,
        name: string,
        data: ValidateImportJob | ConfirmImportJob,
    ): Promise<void> {
        try {
            await this.queue.add(name, data);
        } catch (error) {
            this.logger.error(
                `Could not queue ${name} for import ${id}: ${(error as Error).message}`,
            );
            await this.imports.markFailed(
                id,
                'Could not hand the work to the worker. Try again in a minute',
            );
            throw new ServiceUnavailableException(
                'The work queue is not reachable right now. Try again in a minute',
            );
        }
    }
}
