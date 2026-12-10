import { Module } from '@nestjs/common';
import { TeamWelcomeGateway } from './team-welcome.gateway.js';
import { UserRepository } from './user.repository.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

// PasswordService and SessionService come from the global AuthModule, the email queue from the global QueuesModule.
@Module({
    controllers: [UsersController],
    providers: [UserRepository, UsersService, TeamWelcomeGateway],
    exports: [UserRepository],
})
export class UsersModule {}
