import { Module } from '@nestjs/common';
import { QueuesModule, RedisModule } from '@app/common';
import { DatabaseModule } from '@app/database';
import { WorkerConfigModule } from './config/worker.config.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { EngineModule } from './engine/engine.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { SendersModule } from './senders/senders.module.js';

/** All scheduling and sending happens here. */
@Module({
    imports: [
        WorkerConfigModule,
        DatabaseModule,
        RedisModule,
        QueuesModule,
        SendersModule,
        EngineModule,
        DeliveryModule,
        ImportsModule,
        MaintenanceModule,
    ],
})
export class WorkerModule {}
