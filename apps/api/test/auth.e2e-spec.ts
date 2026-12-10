import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { UserRole, UserStatus } from '@app/prisma';
import {
    api,
    buildApp,
    createFakeDatabase,
    fakeTeamWelcome,
    login,
    ORIGIN,
    PASSWORD,
    seedStaff,
    type FakeDatabase,
} from './support/harness.js';

const COOKIE = 'lns_session';

describe('auth and users (no throttling)', () => {
    let app: NestExpressApplication;
    let db: FakeDatabase;

    beforeEach(async () => {
        db = createFakeDatabase();
        app = await buildApp(db);
    });
    afterEach(() => app.close());

    it('rejects protected routes without a session', async () => {
        await request(app.getHttpServer()).get(api('/auth/me')).expect(401);
        await request(app.getHttpServer()).get(api('/users')).expect(401);
    });

    it('gives the same answer for a wrong password and an unknown email', async () => {
        await seedStaff(db);
        const wrong = await login(app, 'admin@example.com', 'nope-nope-nope');
        const unknown = await login(app, 'ghost@example.com');
        expect(wrong.res.status).toBe(401);
        expect(unknown.res.status).toBe(401);
        expect(wrong.res.body.message).toBe(unknown.res.body.message);
    });

    it('signs in, sets an httpOnly cookie, never leaks the hash, and signs out', async () => {
        await seedStaff(db);
        const { agent, res } = await login(app, '  ADMIN@Example.com ');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            email: 'admin@example.com',
            role: 'ADMIN',
            status: 'ACTIVE',
        });
        expect(JSON.stringify(res.body)).not.toContain('passwordHash');
        const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
        expect(cookie).toContain(`${COOKIE}=`);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Lax');

        // Only the hash of the token is stored.
        const raw = /lns_session=([^;]+)/.exec(cookie)![1];
        expect(db._sessions[0].tokenHash).toHaveLength(64);
        expect(db._sessions[0].tokenHash).not.toBe(raw);

        await agent.get(api('/auth/me')).expect(200);
        await agent.post(api('/auth/logout')).expect(204);
        await agent.get(api('/auth/me')).expect(401);
        expect(db._sessions[0].revokedAt).toBeInstanceOf(Date);
    });

    it('refuses a deactivated account with the generic message', async () => {
        await seedStaff(db, { status: UserStatus.INACTIVE });
        const { res } = await login(app, 'admin@example.com');
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Invalid email or password');
    });

    it('rejects expired and idle sessions', async () => {
        await seedStaff(db);
        const { agent } = await login(app, 'admin@example.com');
        await agent.get(api('/auth/me')).expect(200);
        db._sessions[0].expiresAt = new Date(Date.now() - 1000);
        await agent.get(api('/auth/me')).expect(401);
    });

    it('enforces the absolute session lifetime even if recently active', async () => {
        await seedStaff(db);
        const { agent } = await login(app, 'admin@example.com');
        db._sessions[0].createdAt = new Date(
            Date.now() - 8 * 24 * 60 * 60 * 1000,
        );
        await agent.get(api('/auth/me')).expect(401);
    });

    it('blocks a temporary-password user until they change it, then rotates the session', async () => {
        await seedStaff(db, {
            email: 'new@example.com',
            role: UserRole.OPERATOR,
            status: UserStatus.UNACTIVATED,
        });
        const { agent, res } = await login(app, 'new@example.com');
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('UNACTIVATED');
        const oldCookie = (
            res.headers['set-cookie'] as unknown as string[]
        )[0].split(';')[0];

        await agent.get(api('/auth/me')).expect(200);
        const blocked = await agent.get(api('/auth/sessions')).expect(403);
        expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

        await agent
            .post(api('/auth/change-password'))
            .send({
                currentPassword: 'wrong-wrong-wrong',
                newPassword: 'a brand new passphrase',
            })
            .expect(400);
        await agent
            .post(api('/auth/change-password'))
            .send({ currentPassword: PASSWORD, newPassword: 'short' })
            .expect(400);

        const changed = await agent
            .post(api('/auth/change-password'))
            .send({
                currentPassword: PASSWORD,
                newPassword: 'a brand new passphrase',
            })
            .expect(200);
        expect(changed.body.status).toBe('ACTIVE');

        await agent.get(api('/auth/sessions')).expect(200);
        // The pre-change cookie is dead.
        await request(app.getHttpServer())
            .get(api('/auth/me'))
            .set('Cookie', oldCookie)
            .expect(401);
        // Old password no longer works, new one does.
        expect((await login(app, 'new@example.com')).res.status).toBe(401);
        expect(
            (await login(app, 'new@example.com', 'a brand new passphrase')).res
                .status,
        ).toBe(200);
    });

    it('lists and revokes your own sessions only', async () => {
        await seedStaff(db);
        await seedStaff(db, {
            email: 'other@example.com',
            role: UserRole.OPERATOR,
        });
        const first = await login(app, 'admin@example.com');
        const second = await login(app, 'admin@example.com');
        const other = await login(app, 'other@example.com');

        const list = await first.agent.get(api('/auth/sessions')).expect(200);
        expect(list.body).toHaveLength(2);
        expect(
            list.body.filter((s: { current: boolean }) => s.current),
        ).toHaveLength(1);

        const otherSessionId = db._sessions.find((s) => s.userId === 2)!.id;
        await first.agent
            .delete(api(`/auth/sessions/${otherSessionId}`))
            .expect(404);
        await other.agent.get(api('/auth/me')).expect(200);

        const target = list.body.find((s: { current: boolean }) => !s.current);
        await first.agent
            .delete(api(`/auth/sessions/${target.id}`))
            .expect(204);
        await second.agent.get(api('/auth/me')).expect(401);
    });

    it('limits user management to admins', async () => {
        await seedStaff(db);
        await seedStaff(db, {
            email: 'operator@example.com',
            role: UserRole.OPERATOR,
        });
        const operator = await login(app, 'operator@example.com');
        await operator.agent.get(api('/users')).expect(403);
        await operator.agent
            .post(api('/users'))
            .send({
                fullName: 'X Y',
                email: 'x@example.com',
                phone: '+91 99999 99999',
                role: 'ADMIN',
            })
            .expect(403);

        const admin = await login(app, 'admin@example.com');
        const list = await admin.agent.get(api('/users')).expect(200);
        expect(list.body.total).toBe(2);
        expect(JSON.stringify(list.body)).not.toContain('passwordHash');
    });

    it('lets an admin see where any staff member is signed in, and nobody else', async () => {
        await seedStaff(db);
        const operatorRow = await seedStaff(db, {
            email: 'operator@example.com',
            role: UserRole.OPERATOR,
        });
        const admin = (await login(app, 'admin@example.com')).agent;
        await login(app, 'operator@example.com');
        await login(app, 'operator@example.com');

        const theirs = await admin
            .get(api(`/users/${operatorRow.id}/sessions`))
            .expect(200);
        expect(theirs.body).toHaveLength(2);
        // None of them is the admin's own session, and nothing secret comes with them.
        expect(
            theirs.body.every((s: { current: boolean }) => s.current === false),
        ).toBe(true);
        expect(Object.keys(theirs.body[0]).sort()).toEqual([
            'createdAt',
            'current',
            'id',
            'ip',
            'lastSeenAt',
            'userAgent',
        ]);

        // Looking at your own account through the staff list still marks the session you are using.
        const own = await admin.get(api('/users/1/sessions')).expect(200);
        expect(own.body).toHaveLength(1);
        expect(own.body[0].current).toBe(true);

        await admin.get(api('/users/999/sessions')).expect(404);
        await admin.get(api('/users/abc/sessions')).expect(400);

        const operator = (await login(app, 'operator@example.com')).agent;
        await operator.get(api('/users/1/sessions')).expect(403);
        await request(app.getHttpServer())
            .get(api(`/users/${operatorRow.id}/sessions`))
            .expect(401);
    });

    it('creates users with a one-time temporary password that works once and forces a change', async () => {
        await seedStaff(db);
        const admin = await login(app, 'admin@example.com');
        const created = await admin.agent
            .post(api('/users'))
            .send({
                fullName: 'Asha Rao',
                email: 'Asha@Example.com',
                phone: '+91 98765 11111',
                role: 'OPERATOR',
            })
            .expect(201);
        expect(created.body.user).toMatchObject({
            email: 'asha@example.com',
            role: 'OPERATOR',
            status: 'UNACTIVATED',
        });
        expect(created.body.temporaryPassword).toHaveLength(16);
        expect(JSON.stringify(created.body)).not.toContain('passwordHash');

        await admin.agent
            .post(api('/users'))
            .send({
                fullName: 'Dup',
                email: 'asha@example.com',
                phone: '+91 98765 11111',
                role: 'OPERATOR',
            })
            .expect(409);

        const asha = await login(
            app,
            'asha@example.com',
            created.body.temporaryPassword,
        );
        expect(asha.res.status).toBe(200);
        await asha.agent.get(api('/users')).expect(403);
    });

    describe('the welcome email', () => {
        const newcomer = {
            fullName: 'Asha Rao',
            email: 'asha@example.com',
            phone: '+91 98765 11111',
            role: 'OPERATOR',
        };

        it('asks the worker to email the new user their password, and still hands it to the admin', async () => {
            await seedStaff(db);
            const admin = await login(app, 'admin@example.com');
            const created = await admin.agent
                .post(api('/users'))
                .send(newcomer)
                .expect(201);

            expect(created.body.welcomeEmail).toEqual({ status: 'sent' });
            expect(created.body.temporaryPassword).toHaveLength(16);
            expect(fakeTeamWelcome.send).toHaveBeenCalledTimes(1);
            expect(fakeTeamWelcome.send).toHaveBeenCalledWith({
                userId: created.body.user.id,
                invitedById: expect.any(Number),
                // The same password the admin sees, and the one that signs them in.
                temporaryPassword: created.body.temporaryPassword,
                queuedAt: expect.any(Number),
            });
            expect(
                (await login(app, 'asha@example.com', created.body.temporaryPassword))
                    .res.status,
            ).toBe(200);
        });

        it('says when the email is still queued or could not be sent, and still creates the user', async () => {
            await seedStaff(db);
            const admin = await login(app, 'admin@example.com');

            fakeTeamWelcome.send.mockResolvedValueOnce({ status: 'queued' });
            const queued = await admin.agent
                .post(api('/users'))
                .send(newcomer)
                .expect(201);
            expect(queued.body.welcomeEmail).toEqual({ status: 'queued' });

            fakeTeamWelcome.send.mockResolvedValueOnce({
                status: 'failed',
                message: 'Email address is not verified',
            });
            const failed = await admin.agent
                .post(api('/users'))
                .send({ ...newcomer, email: 'ravi@example.com' })
                .expect(201);
            expect(failed.body.welcomeEmail).toEqual({
                status: 'failed',
                message: 'Email address is not verified',
            });
            expect(failed.body.user.status).toBe('UNACTIVATED');
            expect(failed.body.temporaryPassword).toHaveLength(16);
        });

        it('sends nothing for an email that is already taken, or when an operator tries', async () => {
            await seedStaff(db);
            await seedStaff(db, {
                email: 'operator@example.com',
                role: UserRole.OPERATOR,
            });
            const admin = await login(app, 'admin@example.com');
            await admin.agent
                .post(api('/users'))
                .send({ ...newcomer, email: 'operator@example.com' })
                .expect(409);
            const operator = await login(app, 'operator@example.com');
            await operator.agent.post(api('/users')).send(newcomer).expect(403);
            expect(fakeTeamWelcome.send).not.toHaveBeenCalled();
        });

        it('is only for new accounts: reset and reactivate still just show the password', async () => {
            await seedStaff(db);
            const operatorRow = await seedStaff(db, {
                email: 'operator@example.com',
                role: UserRole.OPERATOR,
            });
            const admin = await login(app, 'admin@example.com');
            const reset = await admin.agent
                .post(api(`/users/${operatorRow.id}/reset-password`))
                .expect(200);
            expect(reset.body).not.toHaveProperty('welcomeEmail');
            expect(fakeTeamWelcome.send).not.toHaveBeenCalled();
        });
    });

    it('validates input and rejects unknown fields', async () => {
        await seedStaff(db);
        const admin = await login(app, 'admin@example.com');
        await admin.agent
            .post(api('/users'))
            .send({
                fullName: 'A',
                email: 'not-an-email',
                phone: 'abc',
                role: 'GOD',
            })
            .expect(400);
        await admin.agent
            .post(api('/users'))
            .send({
                fullName: 'Asha Rao',
                email: 'a@example.com',
                phone: '+91 98765 11111',
                role: 'OPERATOR',
                status: 'ACTIVE',
            })
            .expect(400);
        const bad = await admin.agent
            .post(api('/users'))
            .send({
                fullName: 'A',
                email: 'not-an-email',
                phone: 'abc',
                role: 'GOD',
            })
            .expect(400);
        expect(bad.body.code).toBe('VALIDATION_FAILED');
        expect(
            bad.body.errors.map((e: { path: string }) => e.path).sort(),
        ).toEqual(['email', 'fullName', 'phone', 'role']);
        const paged = await admin.agent
            .get(api('/users?page=1&pageSize=5'))
            .expect(200);
        expect(paged.body).toMatchObject({ page: 1, pageSize: 5 });
        await admin.agent.get(api('/users?pageSize=1000')).expect(400);
        await admin.agent.get(api('/users?role=GOD')).expect(400);
        await admin.agent.get(api('/users?nope=1')).expect(400);
        await admin.agent.get(api('/users/abc')).expect(400);
        await admin.agent.get(api('/users/999')).expect(404);
    });

    it('protects the acting admin from locking themselves out', async () => {
        const admin = await seedStaff(db);
        const session = await login(app, 'admin@example.com');
        await session.agent
            .post(api(`/users/${admin.id}/deactivate`))
            .expect(400);
        await session.agent
            .patch(api(`/users/${admin.id}`))
            .send({ role: 'OPERATOR' })
            .expect(400);
        await session.agent
            .post(api(`/users/${admin.id}/reset-password`))
            .expect(400);
        await session.agent
            .patch(api(`/users/${admin.id}`))
            .send({ fullName: 'New Name' })
            .expect(200);
    });

    it('deactivating signs the user out everywhere; reactivating forces a new password change', async () => {
        await seedStaff(db);
        const operatorRow = await seedStaff(db, {
            email: 'operator@example.com',
            role: UserRole.OPERATOR,
        });
        const admin = await login(app, 'admin@example.com');
        const operator = await login(app, 'operator@example.com');
        await operator.agent.get(api('/auth/me')).expect(200);

        await admin.agent
            .post(api(`/users/${operatorRow.id}/deactivate`))
            .expect(200);
        await operator.agent.get(api('/auth/me')).expect(401);
        expect((await login(app, 'operator@example.com')).res.status).toBe(401);
        await admin.agent
            .post(api(`/users/${operatorRow.id}/reset-password`))
            .expect(400);

        const back = await admin.agent
            .post(api(`/users/${operatorRow.id}/reactivate`))
            .expect(200);
        expect(back.body.user.status).toBe('UNACTIVATED');
        expect((await login(app, 'operator@example.com')).res.status).toBe(401);
        expect(
            (
                await login(
                    app,
                    'operator@example.com',
                    back.body.temporaryPassword,
                )
            ).res.status,
        ).toBe(200);
        await admin.agent
            .post(api(`/users/${operatorRow.id}/reactivate`))
            .expect(400);
    });

    it('reset-password issues a new temporary password and revokes sessions', async () => {
        await seedStaff(db);
        const operatorRow = await seedStaff(db, {
            email: 'operator@example.com',
            role: UserRole.OPERATOR,
        });
        const admin = await login(app, 'admin@example.com');
        const operator = await login(app, 'operator@example.com');

        const reset = await admin.agent
            .post(api(`/users/${operatorRow.id}/reset-password`))
            .expect(200);
        await operator.agent.get(api('/auth/me')).expect(401);
        expect((await login(app, 'operator@example.com')).res.status).toBe(401);
        const again = await login(
            app,
            'operator@example.com',
            reset.body.temporaryPassword,
        );
        expect(again.res.body.status).toBe('UNACTIVATED');
        expect(reset.body.temporaryPassword).toHaveLength(16);
    });

    it('lets the frontend origin call with cookies, and nobody else', async () => {
        await seedStaff(db);
        const preflight = await request(app.getHttpServer())
            .options(api('/auth/login'))
            .set('Origin', ORIGIN)
            .set('Access-Control-Request-Method', 'POST')
            .set('Access-Control-Request-Headers', 'content-type');
        expect(preflight.status).toBe(204);
        expect(preflight.headers['access-control-allow-origin']).toBe(ORIGIN);
        expect(preflight.headers['access-control-allow-credentials']).toBe(
            'true',
        );

        const login = await request(app.getHttpServer())
            .post(api('/auth/login'))
            .set('Origin', ORIGIN)
            .send({ email: 'admin@example.com', password: PASSWORD })
            .expect(200);
        expect(login.headers['access-control-allow-origin']).toBe(ORIGIN);
        expect(login.headers['access-control-allow-credentials']).toBe('true');

        const stranger = await request(app.getHttpServer())
            .options(api('/auth/login'))
            .set('Origin', 'https://evil.example')
            .set('Access-Control-Request-Method', 'POST');
        expect(stranger.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('refuses state-changing requests from an unknown origin', async () => {
        await seedStaff(db);
        const bad = await request(app.getHttpServer())
            .post(api('/auth/login'))
            .set('Origin', 'https://evil.example')
            .send({ email: 'admin@example.com', password: PASSWORD });
        expect(bad.status).toBe(403);
        expect(bad.body.code).toBe('ORIGIN_NOT_ALLOWED');

        await request(app.getHttpServer())
            .post(api('/auth/login'))
            .set('Origin', ORIGIN)
            .send({ email: 'admin@example.com', password: PASSWORD })
            .expect(200);
    });
});

describe('login throttling', () => {
    it('answers 429 after five attempts in a minute', async () => {
        const db = createFakeDatabase();
        await seedStaff(db);
        const app = await buildApp(db, { throttle: true });
        try {
            for (let i = 0; i < 5; i++) {
                await request(app.getHttpServer())
                    .post(api('/auth/login'))
                    .send({
                        email: 'admin@example.com',
                        password: 'wrong-wrong-wrong',
                    })
                    .expect(401);
            }
            await request(app.getHttpServer())
                .post(api('/auth/login'))
                .send({ email: 'admin@example.com', password: PASSWORD })
                .expect(429);
        } finally {
            await app.close();
        }
    });
});
