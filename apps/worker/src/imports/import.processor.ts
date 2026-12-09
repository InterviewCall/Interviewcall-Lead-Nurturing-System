import { Processor } from '@nestjs/bullmq';
import {
    JOBS,
    QUEUES,
    type ConfirmImportJob,
    type ValidateImportJob,
} from '@app/contracts';
import type { Job } from 'bullmq';
import { LoggedWorkerHost } from '../queues/logged-worker-host.js';
import { ImportCheckService } from './import-check.service.js';
import { ImportSaveService } from './import-save.service.js';
import { ImportRepository } from './import.repository.js';

/** Checks uploaded CSVs and, once a person confirms, saves their leads. One upload at a time per worker. */
@Processor(QUEUES.import)
export class ImportProcessor extends LoggedWorkerHost {
    constructor(
        private readonly check: ImportCheckService,
        private readonly save: ImportSaveService,
        private readonly imports: ImportRepository,
    ) {
        super();
    }

    async process(job: Job): Promise<void> {
        const data = job.data as Partial<ValidateImportJob & ConfirmImportJob>;
        const batchId = data.batchId;
        if (typeof batchId !== 'number' || !Number.isInteger(batchId)) {
            throw new Error(`Import job ${job.id} has no batch id`);
        }

        try {
            switch (job.name) {
                case JOBS.validateImport:
                    await this.check.run(batchId);
                    return;
                case JOBS.confirmImport:
                    if (typeof data.confirmedById !== 'number') {
                        throw new Error(`Import job ${job.id} has no user`);
                    }
                    await this.save.run(batchId, data.confirmedById);
                    return;
                default:
                    throw new Error(`Unknown import job: ${job.name}`);
            }
        } catch (error) {
            // Retries ride out a short outage. After the last one, tell the person instead of leaving the upload spinning.
            const attempts = job.opts.attempts ?? 1;
            if (job.attemptsMade + 1 >= attempts) {
                const reason =
                    error instanceof Error ? error.message : String(error);
                await this.imports
                    .fail(batchId, `Could not finish: ${reason}`)
                    .catch((failure: Error) =>
                        this.logger.error(
                            `Could not mark import ${batchId} as failed: ${failure.message}`,
                        ),
                    );
            }
            throw error;
        }
    }
}
