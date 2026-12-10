import { Module } from '@nestjs/common';
import { MessageRepository } from './message.repository.js';
import { MessagesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';

/** The failures view: what did not go out, and sending it again. */
@Module({
    controllers: [MessagesController],
    providers: [MessageRepository, MessagesService],
    exports: [MessageRepository],
})
export class MessagesModule {}
