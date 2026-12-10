import { Module } from '@nestjs/common';
import { AlertNotifier } from './alert-notifier.js';
import { AlertsController } from './alerts.controller.js';
import { AlertsService } from './alerts.service.js';

@Module({
    controllers: [AlertsController],
    providers: [AlertsService, AlertNotifier],
})
export class AlertsModule {}
