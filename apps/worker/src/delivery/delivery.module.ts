import { Module } from '@nestjs/common';
import { ProviderEventProcessor } from './provider-event.processor.js';
import { ProviderEventService } from './provider-event.service.js';

/** Delivery tracking: applies the reports the API receives from SES and AiSensy. */
@Module({ providers: [ProviderEventService, ProviderEventProcessor] })
export class DeliveryModule {}
