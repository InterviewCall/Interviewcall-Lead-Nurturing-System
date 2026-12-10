import { Module } from '@nestjs/common';
import { EngineModule } from '../engine/engine.module.js';
import { MaintenanceProcessor } from './maintenance.processor.js';

@Module({ imports: [EngineModule], providers: [MaintenanceProcessor] })
export class MaintenanceModule {}
