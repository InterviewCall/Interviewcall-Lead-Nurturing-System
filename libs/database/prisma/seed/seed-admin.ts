import argon2 from 'argon2';
import { normalizeEmail } from '../../../common/src/contact/email.js';
import { ARGON2_OPTIONS } from '../../../common/src/security/password-hashing.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
    const value = env[name]?.trim();
    if (!value)
        throw new Error(`Missing required environment variable: ${name}`);
    return value;
}

/** Creates the first admin. An account that already exists is left exactly as it is. */
export async function seedAdmin(prisma: PrismaClient, env: Env): Promise<void> {
    const email = normalizeEmail(required(env, 'SEED_ADMIN_EMAIL'));
    if (!email)
        throw new Error('SEED_ADMIN_EMAIL is not a valid email address');

    const existing = await prisma.user.findUnique({
        where: { email },
        select: { id: true },
    });
    if (existing) {
        console.log(
            `Admin already present, left unchanged [id=${existing.id}]`,
        );
        return;
    }

    const password = env.SEED_ADMIN_PASSWORD ?? '';
    if (password.length < 10 || password.length > 128) {
        throw new Error(
            'SEED_ADMIN_PASSWORD must be between 10 and 128 characters',
        );
    }

    const created = await prisma.user.create({
        data: {
            email,
            fullName: required(env, 'SEED_ADMIN_FULL_NAME'),
            phone: required(env, 'SEED_ADMIN_PHONE'),
            passwordHash: await argon2.hash(password, ARGON2_OPTIONS),
            role: 'ADMIN',
            status: 'ACTIVE',
        },
        select: { id: true },
    });
    console.log(`Admin created [id=${created.id}]`);
}
