import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

/** Longer than the slowest provider call, so a send in flight can finish. stop_grace_period in deploy/compose.yaml must be above this. */
const SHUTDOWN_LIMIT_MS = 30_000;

// No HTTP server: this process only consumes queues. The Redis connections keep it alive,
// and SIGTERM/SIGINT let running jobs finish before it exits.
async function bootstrap() {
    const app = await NestFactory.createApplicationContext(WorkerModule);
    app.enableShutdownHooks();
    const logger = new Logger('Worker');
    // Closing waits for Redis, so without a limit an outage could keep the process from ever stopping.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.once(signal, () => {
            setTimeout(() => {
                logger.error('Shutdown took too long, exiting');
                process.exit(1);
            }, SHUTDOWN_LIMIT_MS).unref();
        });
    }
    logger.log('Worker started');
}
await bootstrap();
