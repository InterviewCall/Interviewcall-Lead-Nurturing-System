import { Module } from '@nestjs/common';
import { LeadSourcesModule } from '../lead-sources/lead-sources.module.js';
import { ImportRepository } from './import.repository.js';
import { ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';

// The import queue comes from the global QueuesModule.
@Module({
    imports: [LeadSourcesModule],
    controllers: [ImportsController],
    providers: [ImportRepository, ImportsService],
})
export class ImportsModule {}
