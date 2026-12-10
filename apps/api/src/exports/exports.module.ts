import { Module } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

@Module({
    imports: [ReportsModule],
    controllers: [ExportsController],
    providers: [ExportsService],
})
export class ExportsModule {}
