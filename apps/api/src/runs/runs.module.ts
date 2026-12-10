import { Module } from '@nestjs/common';
import { RunRepository } from './run.repository.js';
import { LeadRunsController, RunsController } from './runs.controller.js';
import { RunsService } from './runs.service.js';

@Module({
    controllers: [RunsController, LeadRunsController],
    providers: [RunRepository, RunsService],
})
export class RunsModule {}
