import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { QueuesModule, RedisModule } from '@app/common';
import { DatabaseModule } from '@app/database';
import { AuditModule } from './audit/audit.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthModule } from './auth/auth.module.js';
import { RolesGuard } from './auth/roles.guard.js';
import { AppConfigModule } from './config/app.config.js';
import { HealthModule } from './health/health.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { LeadSourcesModule } from './lead-sources/lead-sources.module.js';
import { LeadsModule } from './leads/leads.module.js';
import { UsersModule } from './users/users.module.js';

/** The API handles people and, later, provider webhooks. It never sends a message: that is the worker's job. */
@Module({
    imports: [
        AppConfigModule,
        DatabaseModule,
        RedisModule,
        QueuesModule,
        // Per client IP, so TRUST_PROXY_HOPS must match the proxies in front of the API. In memory, which is
        // right for one API process; move the storage to Redis if the API is ever scaled out. Login and the
        // other sensitive routes set their own, much lower, limits.
        ThrottlerModule.forRoot({
            throttlers: [{ name: 'default', ttl: 60_000, limit: 600 }],
        }),
        AuthModule,
        AuditModule,
        UsersModule,
        LeadSourcesModule,
        LeadsModule,
        ImportsModule,
        HealthModule,
    ],
    providers: [
        // Order matters: throttle first, then require a session, then check the role.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
    ],
})
export class ApiModule {}
