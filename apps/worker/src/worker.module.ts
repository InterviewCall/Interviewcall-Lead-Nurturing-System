import { Module } from '@nestjs/common';
import { QueuesModule, RedisModule } from '@app/common';
import { DatabaseModule } from '@app/database';
import { WorkerConfigModule } from './config/worker.config.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { SendersModule } from './senders/senders.module.js';

/** All scheduling and sending happens here. The import, dispatch and send processors join as they are built. */
@Module({
    imports: [
        WorkerConfigModule,
        DatabaseModule,
        RedisModule,
        QueuesModule,
        SendersModule,
        MaintenanceModule,
    ],
})
export class WorkerModule {}
