import { Module } from '@nestjs/common';
import { SequenceRepository } from './sequence.repository.js';
import {
    SenderProfilesController,
    SequencesController,
    TemplatesController,
} from './sequences.controller.js';
import { SequencesService } from './sequences.service.js';
import { TestSendGateway } from './test-send.gateway.js';

@Module({
    controllers: [
        SequencesController,
        SenderProfilesController,
        TemplatesController,
    ],
    providers: [SequenceRepository, SequencesService, TestSendGateway],
})
export class SequencesModule {}
