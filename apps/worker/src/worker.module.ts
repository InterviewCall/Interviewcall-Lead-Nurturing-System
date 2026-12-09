import { Module } from '@nestjs/common';
import { QueuesModule, RedisModule } from '@app/common';
import { DatabaseModule } from '@app/database';
import { WorkerConfigModule } from './config/worker.config.js';
import { ImportsModule } from './imports/imports.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { SendersModule } from './senders/senders.module.js';

/** All scheduling and sending happens here. The dispatch and send processors join as they are built. */
@Module({
    imports: [
        WorkerConfigModule,
        DatabaseModule,
        RedisModule,
        QueuesModule,
        SendersModule,
        ImportsModule,
        MaintenanceModule,
    ],
})
export class WorkerModule {}
