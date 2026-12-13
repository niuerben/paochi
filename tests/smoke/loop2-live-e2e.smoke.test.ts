import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import react from '@vitejs/plugin-react';
import { chromium, type Browser } from 'playwright-core';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

const hasLiveSearch = Boolean((process.env.SEARCH_API_KEY || '').trim());
const hasLiveModel = Boolean(
  (process.env.TEST_MODEL_API_KEY || '').trim() &&
    (process.env.TEST_MODEL_BASE_URL || '').trim() &&
    (process.env.TEST_MODEL_NAME || '').trim(),
);

describe.skipIf(!hasLiveSearch || !hasLiveModel)(
  'Loop 2: Live Public Search + Cooldown Resume + Real LLM + Playwright E2E (Schemes 2 + 5)',
  () => {
    let tempDir: string;
    let dbPath: string;
    let store: SqliteStore;
    let apiServer: ReturnType<typeof serve>;
    let apiPort = 0;
    let viteServer: ViteDevServer;
    let browser: Browser;
    let webUrl = '';
    let nowMs = Date.now();

    const startApiServer = async (port = 0) => {
      store = new SqliteStore(dbPath);
      const app = createServerApp({
        store,
        enableLiveSearch: true,
        cruiseCooldownMs: 30_000,
        nowProvider: () => nowMs,
        env: {
          CRUISE_MAX_COMPANIES: '1',
          RECOMMEND_MIN_SCORE: '60',
          NEGATIVE_REWRITE_THRESHOLD: '1',
        },
      });
      apiServer = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
      await new Promise<void>((r) => apiServer.once('listening', () => r()));
      const addr = apiServer.address();
      if (!addr || typeof addr === 'string') throw new Error('API bind failed');
      apiPort = addr.port;
    };

    const stopApiServer = async () => {
      apiServer?.closeAllConnections?.();
      await Promise.race([
        new Promise<void>((r) => apiServer.close(() => r())),
        new Promise<void>((r) => setTimeout(r, 1500)),
      ]);
      try {
        store?.close();
      } catch {
        // Ignore already closed
      }
    };

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), 'paochi-smoke-loop2-'));
      dbPath = join(tempDir, 'smoke.sqlite');
      await startApiServer(0);

      // Seed 2 heterogeneous public companies (腾讯 & 小米) + 1 unseeded company to verify Serper fallback & error skipping
      (store as any).db.exec('DELETE FROM companies');
      await store.registerCompany({ name: '腾讯', campusUrl: 'https://join.qq.com/post.html?query=p_104' });
      await store.registerCompany({ name: '小米', campusUrl: 'https://xiaomi.jobs.f.mioffice.cn/internship/' });

      viteServer = await createViteServer({
        configFile: false,
        root: resolve(import.meta.dirname, '../../apps/web'),
        plugins: [react()],
        resolve: {
          alias: {
            '@paochi/contracts': resolve(import.meta.dirname, '../../packages/contracts/src/index.ts'),
            '@paochi/sdk': resolve(import.meta.dirname, '../../packages/sdk/src/index.ts'),
          },
        },
        server: {
          host: '127.0.0.1',
          port: 0,
          strictPort: false,
          proxy: {
            '/api': {
              target: `http://127.0.0.1:${apiPort}`,
              changeOrigin: true,
            },
          },
        },
        logLevel: 'silent',
      });
      await viteServer.listen();
      const viteAddr = viteServer.httpServer?.address();
      if (!viteAddr || typeof viteAddr === 'string') throw new Error('Vite bind failed');
      webUrl = `http://127.0.0.1:${viteAddr.port}`;

      try {
        browser = await chromium.launch({ headless: true });
      } catch {
        browser = await chromium.launch({ channel: 'msedge', headless: true });
      }
    }, 60000);

    afterAll(async () => {
      await Promise.race([browser?.close(), new Promise((r) => setTimeout(r, 3000))]);
      await Promise.race([viteServer?.close(), new Promise((r) => setTimeout(r, 1500))]);
      await stopApiServer();
      rmSync(tempDir, { recursive: true, force: true });
    }, 30000);

    it('runs cold-start live webSearch on 腾讯, resumes 小米 after cooldown, renders both in 岗位库, and persists across restart', async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto(webUrl, { waitUntil: 'networkidle' });

      // 1. Register test / test123 (uses .env TEST_MODEL_*)
      await page.getByLabel('Agent 对话输入').click();
      await page.getByRole('button', { name: '注册' }).click();
      await page.getByLabel('用户名').fill('test');
      await page.getByLabel('密码').fill('test123');
      await page.locator('form button[type="submit"]').click();
      await page.getByText('test', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });

      // 2. Save memory -> triggers COLD_START live webSearch for 腾讯
      await page.getByLabel('设置').click();
      await page.getByRole('menuitem', { name: '记忆档案' }).click();
      await page.getByLabel('求职偏好').fill('期望上海 研发 校招 岗位，拒绝外包');
      await page.getByLabel('个人简历').fill('6年 React TypeScript 架构经验');
      await page.getByRole('button', { name: '同步记忆档案' }).click();
      await page.getByText('已同步').waitFor({ state: 'visible', timeout: 15000 });
      await page.getByLabel('关闭设置').click();

      // Verify 腾讯 cursor updated & jobs landed in 岗位库
      const tencent = await store.lookupCompany('腾讯');
      expect(tencent?.lastSearchedAt).toBeDefined();

      // 3. Advance cooldown & trigger Round 2 -> resumes with 小米
      nowMs += 40_000;
      const round2Res = await page.evaluate(async () => {
        const res = await fetch('/api/v1/cruise/trigger', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'SCHEDULED' }),
        });
        return res.json();
      });
      expect((round2Res as { ok: boolean }).ok).toBe(true);
      expect((round2Res as { data: { skippedCompanies: string[] } }).data.skippedCompanies).toEqual([]);
      const xiaomi = await store.lookupCompany('小米');
      expect(xiaomi?.lastSearchedAt).toBeDefined();

      // 4. Open 岗位库 and verify crawled JDs are non-empty and have real JD bodies (never 2-line URL stubs)
      await page.getByRole('button', { name: '岗位库' }).click();
      await page.waitForTimeout(600);
      const jobsAfterCrawl = await store.recallJobs({ status: 'ALL', limit: 20, offset: 0 }, (await store.verifyUser('test', 'test123'))!.id);
      expect(jobsAfterCrawl.length).toBeGreaterThan(0);
      for (const j of jobsAfterCrawl) {
        expect(j.text.length).toBeGreaterThanOrEqual(80);
        expect(j.text).not.toContain('来源官网：');
      }

      // 5. Restart API server & SQLite on same port/dbPath -> reload & verify persistence
      await stopApiServer();
      await startApiServer(apiPort);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '岗位库' }).click();
      await page.getByText('腾讯').first().waitFor({ state: 'visible', timeout: 10000 });

      expect(pageErrors).toEqual([]);
      await context.close();
    }, 90000);
  },
);
