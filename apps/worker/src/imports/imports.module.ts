import { Module } from '@nestjs/common';
import { ImportCheckService } from './import-check.service.js';
import { ImportSaveService } from './import-save.service.js';
import { ImportProcessor } from './import.processor.js';
import { ImportRepository } from './import.repository.js';

@Module({
    providers: [
        ImportRepository,
        ImportCheckService,
        ImportSaveService,
        ImportProcessor,
    ],
})
export class ImportsModule {}
