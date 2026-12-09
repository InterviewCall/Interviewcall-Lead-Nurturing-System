import { Module } from '@nestjs/common';
import { LeadSourcesModule } from '../lead-sources/lead-sources.module.js';
import { LeadRepository } from './lead.repository.js';
import { LeadsController } from './leads.controller.js';
import { LeadsService } from './leads.service.js';

@Module({
    imports: [LeadSourcesModule],
    controllers: [LeadsController],
    providers: [LeadRepository, LeadsService],
})
export class LeadsModule {}
