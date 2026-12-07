import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
    schema: 'libs/database/prisma',
    migrations: {
        path: 'libs/database/prisma/migrations',
        seed: 'tsx libs/database/prisma/seed.ts',
    },
    // `prisma generate` needs no database, so a fresh clone can install without a .env.
    // The commands that do need one say so when DATABASE_URL is missing.
    ...(process.env.DATABASE_URL && { datasource: { url: process.env.DATABASE_URL } }),
});
