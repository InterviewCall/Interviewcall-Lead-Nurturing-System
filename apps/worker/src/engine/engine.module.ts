import { Module } from '@nestjs/common';
import { SendersModule } from '../senders/senders.module.js';
import { DispatchProcessor } from './dispatch.processor.js';
import { DispatchService } from './dispatch.service.js';
import { EngineRepository } from './engine.repository.js';
import { EmailSendProcessor, WhatsAppSendProcessor } from './send.processor.js';
import { SendService } from './send.service.js';
import { StrandedService } from './stranded.service.js';
import { TeamWelcomeService } from './team-welcome.service.js';
import { TestSendService } from './test-send.service.js';

/** The sending engine: the dispatcher, the two senders and the repair job. */
@Module({
    imports: [SendersModule],
    providers: [
        EngineRepository,
        DispatchService,
        DispatchProcessor,
        SendService,
        TestSendService,
        TeamWelcomeService,
        EmailSendProcessor,
        WhatsAppSendProcessor,
        StrandedService,
    ],
    exports: [StrandedService],
})
export class EngineModule {}
