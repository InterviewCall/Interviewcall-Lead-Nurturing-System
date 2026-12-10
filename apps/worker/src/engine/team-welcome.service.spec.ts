import { TEAM_WELCOME_MAX_AGE_MS, type TeamWelcomeJob } from '@app/contracts';
import { UserRole, UserStatus } from '@app/prisma';
import { loadWorkerConfig } from '../config/worker.config.js';
import type { OutgoingEmail } from '../senders/email/email-sender.js';
import { SendError } from '../senders/send-error.js';
import { TeamWelcomeService } from './team-welcome.service.js';

const config = loadWorkerConfig({
    ALLOWED_ORIGINS: 'https://app.example.com',
});

const users: Record<
    number,
    { fullName: string; email: string; role: UserRole; status: UserStatus }
> = {
    1: {
        fullName: 'Sunyul Hossen',
        email: 'sunyul@example.com',
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
    },
    2: {
        fullName: '  aRIJIT ganguly',
        email: 'arijit@example.com',
        role: UserRole.OPERATOR,
        status: UserStatus.UNACTIVATED,
    },
};

function build(overrides: Partial<typeof users> = {}) {
    const sent: OutgoingEmail[] = [];
    const email = {
        send: vi.fn(async (message: OutgoingEmail) => {
            sent.push(message);
            return { providerMessageId: 'ses-1' };
        }),
    };
    const rows = { ...users, ...overrides };
    const db = {
        user: {
            findUnique: vi.fn(async ({ where }: { where: { id: number } }) =>
                rows[where.id] ?? null,
            ),
        },
    };
    const service = new TeamWelcomeService(db as never, email, config);
    return { service, sent, email, db };
}

const job = (over: Partial<TeamWelcomeJob> = {}): TeamWelcomeJob => ({
    userId: 2,
    invitedById: 1,
    temporaryPassword: 'Xk9mPq2RtVw4HnZc',
    queuedAt: Date.now(),
    ...over,
});

describe('TeamWelcomeService', () => {
    it('emails the new team member their password from the system address, with the sign-in link', async () => {
        const { service, sent } = build();
        await expect(service.send(job())).resolves.toEqual({
            providerMessageId: 'ses-1',
        });
        expect(sent).toHaveLength(1);
        const [mail] = sent;
        expect(mail).toMatchObject({
            from: {
                name: 'Nurture',
                email: 'admin@notification.workr.club',
            },
            to: 'arijit@example.com',
            subject: 'Your Nurture account is ready',
        });
        for (const body of [mail!.text, mail!.html]) {
            expect(body).toContain('Arijit');
            expect(body).toContain('Sunyul Hossen');
            expect(body).toContain('an operator');
            expect(body).toContain('Xk9mPq2RtVw4HnZc');
            expect(body).toContain('arijit@example.com');
            expect(body).toContain('https://app.example.com/login');
        }
    });

    it('sends no unsubscribe header, because it is not a nurture message', async () => {
        const { service, sent } = build();
        await service.send(job());
        expect(sent[0]).not.toHaveProperty('unsubscribeUrl');
    });

    it('refuses a welcome that has waited too long', async () => {
        const { service, email } = build();
        const stale = job({ queuedAt: Date.now() - TEAM_WELCOME_MAX_AGE_MS - 1 });
        await expect(service.send(stale)).rejects.toThrow(/waited too long/);
        expect(email.send).not.toHaveBeenCalled();
    });

    it('does not send a password that is no longer the one that works', async () => {
        const { service, email } = build({
            2: { ...users[2]!, status: UserStatus.ACTIVE },
        });
        const error = await service.send(job()).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(SendError);
        expect((error as Error).message).toMatch(/already signed in/);
        expect(email.send).not.toHaveBeenCalled();

        const gone = build({ 2: undefined as never });
        await expect(gone.service.send(job())).rejects.toThrow(/no longer exists/);
    });

    it('still greets them when the admin who added them has been removed', async () => {
        const { service, sent } = build({ 1: undefined as never });
        await service.send(job());
        expect(sent[0]!.text).toContain('An admin has added you');
    });

    it('lets the provider failure through, for the API to report', async () => {
        const { service, email } = build();
        email.send.mockRejectedValueOnce(
            new SendError('Email address is not verified', 'permanent'),
        );
        await expect(service.send(job())).rejects.toThrow(/not verified/);
    });
});
