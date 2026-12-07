import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc';

export default defineConfig({
    // Resolves the path aliases declared in tsconfig.json.
    resolve: { tsconfigPaths: true },
    // Vite's own transform drops decorator metadata, which breaks Nest's constructor injection. SWC emits it.
    plugins: [swc.vite({ module: { type: 'es6' } })],
    test: {
        globals: true,
        root: './',
        setupFiles: ['dotenv/config'],
        include: ['**/*.spec.ts'],
        exclude: ['**/node_modules/**', '**/dist/**', '**/generated/**', '**/_to_delete/**'],
    },
});
