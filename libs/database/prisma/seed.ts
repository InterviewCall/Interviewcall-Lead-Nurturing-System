import 'dotenv/config';

import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { databaseConnection } from '../src/connection.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { seedAdmin } from './seed/seed-admin.js';
import { seedWorkr } from './seed/seed-workr.js';

/** Safe to run again: it only adds what is missing, and never overwrites a password or a template. */
async function main(): Promise<void> {
    const prisma = new PrismaClient({
        adapter: new PrismaMariaDb({
            ...databaseConnection(),
            connectionLimit: 2,
        }),
    });
    try {
        await seedAdmin(prisma, process.env);
        await seedWorkr(prisma, process.env);
    } finally {
        await prisma.$disconnect();
    }
}

main().catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exit(1);
});
