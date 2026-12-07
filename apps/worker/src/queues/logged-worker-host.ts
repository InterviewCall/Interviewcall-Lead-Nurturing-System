import { Logger } from '@nestjs/common';
import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import { throttledErrorReporter } from '@app/common';
import type { Job } from 'bullmq';

/** The base for every processor, so connection problems and failed jobs are always logged. */
export abstract class LoggedWorkerHost extends WorkerHost {
    protected readonly logger = new Logger(this.constructor.name);
    private readonly reportError = throttledErrorReporter((message) =>
        this.logger.warn(message),
    );

    @OnWorkerEvent('error')
    onWorkerError(error: Error): void {
        this.reportError(error);
    }

    @OnWorkerEvent('failed')
    onJobFailed(job: Job | undefined, error: Error): void {
        this.logger.error(
            `Job ${job?.name ?? 'unknown'} ${job?.id ?? ''} failed: ${error.message}`,
        );
    }
}
