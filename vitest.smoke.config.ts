import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@paochi/contracts': resolve(import.meta.dirname, 'packages/contracts/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/smoke/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 240000,
  },
});
