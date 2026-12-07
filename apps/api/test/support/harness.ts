import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
import request from 'supertest';
import { ARGON2_OPTIONS, REDIS } from '@app/common';
import { DatabaseService } from '@app/database';
import { UserRole, UserStatus } from '@app/prisma';
import { ApiModule } from '../../src/api.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadConfig } from '../../src/config/app.config.js';
import { createFakeDatabase, type FakeDatabase } from './fake-database.js';

export const ORIGIN = 'http://localhost:3100';
export const PASSWORD = 'correct horse battery';
export const api = (path: string) => `/api/v1${path}`;

let passwordHash: string | undefined;

/** Adds a staff user straight to the fake database. */
export async function seedStaff(
    db: FakeDatabase,
    overrides: Partial<{
        email: string;
        role: UserRole;
        status: UserStatus;
    }> = {},
) {
    passwordHash ??= await argon2.hash(PASSWORD, ARGON2_OPTIONS);
    return db.user.create({
        data: {
            fullName: 'Test Person',
            email: overrides.email ?? 'admin@example.com',
            phone: '+91 98765 43210',
            passwordHash,
            role: overrides.role ?? UserRole.ADMIN,
            status: overrides.status ?? UserStatus.ACTIVE,
        },
    });
}

/** Stands in for the Redis client the health check uses. */
export const fakeRedis = {
    up: true,
    heartbeat: null as string | null,
    async get(_key: string) {
        if (!this.up) throw new Error('Redis is down');
        return this.heartbeat;
    },
    disconnect() {},
};

/** The real API with a fake database and a fake Redis, so these tests need no servers. */
export async function buildApp(
    db: FakeDatabase,
    { throttle = false } = {},
): Promise<NestExpressApplication> {
    process.env.ALLOWED_ORIGINS = ORIGIN;
    process.env.COOKIE_SECURE = 'false';
    process.env.SESSION_COOKIE_NAME = 'lns_session';
    const builder = Test.createTestingModule({ imports: [ApiModule] })
        .overrideProvider(DatabaseService)
        .useValue(db)
        .overrideProvider(REDIS)
        .useValue(fakeRedis);
    if (!throttle)
        builder
            .overrideGuard(ThrottlerGuard)
            .useValue({ canActivate: () => true });
    const moduleRef = await builder.compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app, loadConfig());
    await app.init();
    return app;
}

export async function login(
    app: NestExpressApplication,
    email: string,
    password = PASSWORD,
) {
    const agent = request.agent(app.getHttpServer());
    const res = await agent.post(api('/auth/login')).send({ email, password });
    return { agent, res };
}

export { createFakeDatabase };
export type { FakeDatabase };
