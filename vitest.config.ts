import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@paochi/contracts': resolve(import.meta.dirname, 'packages/contracts/src/index.ts'),
      '@paochi/sdk': resolve(import.meta.dirname, 'packages/sdk/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.smoke.test.ts', '**/smoke/**'],
    testTimeout: 20000,
  },
});
