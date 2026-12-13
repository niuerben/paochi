import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// 确保将根目录 .env 真实环境变量注入 process.env，供实弹冒烟测试读取
const envPath = resolve(import.meta.dirname, '.env');
if (existsSync(envPath)) {
  const content = readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    if (key && !(key in process.env)) {
      process.env[key] = rest.join('=').trim();
    }
  }
}

export default defineConfig({
  resolve: {
    alias: {
      '@paochi/contracts': resolve(import.meta.dirname, 'packages/contracts/src/index.ts'),
      '@paochi/sdk': resolve(import.meta.dirname, 'packages/sdk/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/smoke/**/*.test.ts', 'tests/smoke/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 240000,
  },
});
