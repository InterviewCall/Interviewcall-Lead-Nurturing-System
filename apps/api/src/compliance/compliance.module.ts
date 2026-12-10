import { Module } from '@nestjs/common';
import { SuppressionRepository } from './suppression.repository.js';
import { SuppressionsController } from './suppressions.controller.js';
import { SuppressionsService } from './suppressions.service.js';
import { UnsubscribeController } from './unsubscribe.controller.js';
import { UnsubscribeService } from './unsubscribe.service.js';

/** Stopping rules: the unsubscribe link, and the do-not-contact list staff manage. */
@Module({
    controllers: [SuppressionsController, UnsubscribeController],
    providers: [SuppressionRepository, SuppressionsService, UnsubscribeService],
})
export class ComplianceModule {}
