import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
    api,
    buildApp,
    createFakeDatabase,
    fakeRedis,
    type FakeDatabase,
} from './support/harness.js';

describe('health', () => {
    let app: NestExpressApplication;
    let db: FakeDatabase;
    const get = () => request(app.getHttpServer()).get(api('/health'));

    beforeEach(async () => {
        fakeRedis.up = true;
        fakeRedis.heartbeat = null;
        db = createFakeDatabase();
        app = await buildApp(db);
    });
    afterEach(() => app.close());

    it('needs no session, and says when the worker has never reported', async () => {
        await get().expect(200, {
            status: 'ok',
            worker: { status: 'down', lastSeenAt: null },
        });
    });

    it('reports the last worker heartbeat', async () => {
        fakeRedis.heartbeat = '2026-12-05T09:00:00.000Z';
        await get().expect(200, {
            status: 'ok',
            worker: { status: 'up', lastSeenAt: '2026-12-05T09:00:00.000Z' },
        });
    });

    it('fails when Redis is unreachable', async () => {
        fakeRedis.up = false;
        const res = await get().expect(503);
        expect(res.body.message).toBe('Redis unreachable');
    });

    it('fails when the database is unreachable', async () => {
        db.$queryRaw = async () => {
            throw new Error('down');
        };
        const res = await get().expect(503);
        expect(res.body.message).toBe('Database unreachable');
    });
});
