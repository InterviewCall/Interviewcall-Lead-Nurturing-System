import { Module } from '@nestjs/common';
import { LeadSourceRepository } from './lead-source.repository.js';
import { LeadSourcesController } from './lead-sources.controller.js';
import { LeadSourcesService } from './lead-sources.service.js';

@Module({
    controllers: [LeadSourcesController],
    providers: [LeadSourceRepository, LeadSourcesService],
    exports: [LeadSourceRepository],
})
export class LeadSourcesModule {}
