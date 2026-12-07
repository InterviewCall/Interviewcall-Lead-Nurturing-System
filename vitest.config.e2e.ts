import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc';

export default defineConfig({
    resolve: { tsconfigPaths: true },
    plugins: [swc.vite({ module: { type: 'es6' } })],
    test: {
        globals: true,
        root: './',
        setupFiles: ['dotenv/config'],
        include: ['**/*.e2e-spec.ts'],
        exclude: ['**/node_modules/**', '**/dist/**', '**/generated/**', '**/_to_delete/**'],
    },
});
