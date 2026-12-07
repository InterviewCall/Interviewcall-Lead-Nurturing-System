import {
    Injectable,
    Logger,
    OnModuleDestroy,
    OnModuleInit,
} from '@nestjs/common';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@app/prisma';
import { databaseConnection } from './connection.js';

@Injectable()
export class DatabaseService
    extends PrismaClient
    implements OnModuleInit, OnModuleDestroy
{
    private readonly logger = new Logger(DatabaseService.name);

    constructor() {
        super({
            adapter: new PrismaMariaDb({
                ...databaseConnection(),
                connectionLimit: 5,
                idleTimeout: 300,
            }),
        });
    }

    async onModuleInit(): Promise<void> {
        await this.$connect();
        this.logger.log('Prisma client initialised');
    }

    async onModuleDestroy(): Promise<void> {
        await this.$disconnect();
    }
}
