import { Global, Module } from '@nestjs/common';
import { AuditLogRepository } from './audit-log.repository.js';
import { AuditLogsController } from './audit-logs.controller.js';
import { AuditService } from './audit.service.js';

@Global()
@Module({
    controllers: [AuditLogsController],
    providers: [AuditService, AuditLogRepository],
    exports: [AuditService],
})
export class AuditModule {}
