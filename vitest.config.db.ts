import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc';

/** Tests that need the real MySQL that DATABASE_URL points to, with every migration applied. */
export default defineConfig({
    resolve: { tsconfigPaths: true },
    plugins: [swc.vite({ module: { type: 'es6' } })],
    test: {
        globals: true,
        root: './',
        setupFiles: ['dotenv/config'],
        include: ['**/*.db-spec.ts'],
        exclude: [
            '**/node_modules/**',
            '**/dist/**',
            '**/generated/**',
            '**/_to_delete/**',
        ],
        // They share one database, and a big upload takes a few seconds.
        fileParallelism: false,
        testTimeout: 120_000,
        hookTimeout: 60_000,
    },
});
