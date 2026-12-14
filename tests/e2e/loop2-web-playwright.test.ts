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

describe('Loop 2: Playwright Web E2E (Guest Gate, Quiet Mode, Heterogeneous JD Render, Pagination, Dislike)', () => {
  let tempDir: string;
  let store: SqliteStore;
  let apiServer: ReturnType<typeof serve>;
  let viteServer: ViteDevServer;
  let browser: Browser;
  let webUrl = '';
  let apiBaseUrl = '';

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'paochi-e2e-loop2-'));
    store = new SqliteStore(join(tempDir, 'e2e.sqlite'));

    const app = createServerApp({
      store,
      env: { NEGATIVE_REWRITE_THRESHOLD: '2', RECOMMEND_MIN_SCORE: '75' },
    });
    apiServer = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => apiServer.once('listening', () => r()));
    const apiAddr = apiServer.address();
    if (!apiAddr || typeof apiAddr === 'string') throw new Error('API bind failed');
    apiBaseUrl = `http://127.0.0.1:${apiAddr.port}`;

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
            target: apiBaseUrl,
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
    if (apiServer) {
      apiServer.closeAllConnections?.();
      await Promise.race([
        new Promise<void>((r) => apiServer.close(() => r())),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    }
    store?.close();
    rmSync(tempDir, { recursive: true, force: true });
  }, 30000);

  it('enforces guest gate, persists quiet mode, renders heterogeneous JDs & pagination, and handles dislike feedback', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(webUrl, { waitUntil: 'networkidle' });

    // 1. Guest gate: clicking Agent input as unauthenticated guest opens AuthModal
    await page.getByLabel('Agent 对话输入').click();
    await page.getByRole('button', { name: '注册' }).waitFor({ state: 'visible' });

    // Register test / test123 via AuthModal
    await page.getByRole('button', { name: '注册' }).click();
    await page.getByLabel('用户名').fill('test');
    await page.getByLabel('密码').fill('test123');
    await page.locator('form button[type="submit"]').click();
    await page.getByText('test', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });

    // 2. Quiet mode toggle & reload persistence
    await page.getByRole('button', { name: /自动巡航/ }).click();
    const quietCheckbox = page.getByLabel('启用夜间静默 (23:00–07:00)');
    expect(await quietCheckbox.isChecked()).toBe(false);
    await quietCheckbox.check();
    expect(await quietCheckbox.isChecked()).toBe(true);

    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /自动巡航/ }).click();
    expect(await page.getByLabel('启用夜间静默 (23:00–07:00)').isChecked()).toBe(true);
    // Close popover
    await page.getByRole('button', { name: /自动巡航/ }).click();

    // 3. Import 25 heterogeneous jobs via authenticated browser fetch (including extreme formats)
    await page.evaluate(async () => {
      await fetch('/api/v1/preference/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ promptText: '期望上海 React TypeScript 工作台岗位' }),
      });
      await fetch('/api/v1/resume/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '6年 React TypeScript 架构经验' }),
      });

      const batch = [
        {
          title: 'AI 工作台前端专家',
          company: '星云智算',
          text: 'React TypeScript 上海工作台 35-50K',
          salary: '35-50K',
          location: '上海',
          status: 'OPEN',
        },
        {
          title: '极端格式 <script>alert(1)</script> 超长标题'.repeat(2),
          company: '异构公司B',
          text: '无薪资且超长无换行正文：' + 'X'.repeat(300) + ' & Emoji 🚀',
          status: 'OPEN',
        },
        {
          title: '已下架测试岗',
          company: '归档公司C',
          text: '岗位已关闭',
          status: 'CLOSED',
        },
      ];
      for (let i = 4; i <= 25; i += 1) {
        batch.push({
          title: `后端开发工程师-${i}`,
          company: `企业${i}`,
          text: `Node.js PostgreSQL 岗位 ${i}`,
          status: 'OPEN',
        });
      }
      for (const item of batch) {
        await fetch('/api/v1/jobs/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item),
        });
      }
      await fetch('/api/v1/cruise/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'COLD_START' }),
      });
    });

    await page.reload({ waitUntil: 'networkidle' });

    // Verify 精选直投 received the >=75 recommendation
    await page.getByText('AI 工作台前端专家').first().waitFor({ state: 'visible', timeout: 5000 });

    // 4. Switch to 岗位库 -> test status filters, heterogeneous JD render, pagination, and Ctrl+A
    await page.getByRole('button', { name: '岗位库' }).click();
    await page.getByRole('button', { name: '全部 25' }).waitFor({ state: 'visible', timeout: 5000 });
    expect(await page.getByRole('button', { name: '在招 24' }).isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: '已下架 1' }).isVisible()).toBe(true);
    expect(await page.getByText('1 / 2').isVisible()).toBe(true);

    // Search for 异构公司B and inspect detail pane safely
    await page.getByLabel('筛选岗位').fill('异构公司B');
    await page.getByText('异构公司B').first().waitFor({ state: 'visible', timeout: 3000 });
    await page.getByText('异构公司B').first().click();
    await page.getByText('无薪资且超长无换行正文').first().waitFor({ state: 'visible' });

    // Clear search and verify multi-job switching on Page 1
    await page.getByLabel('筛选岗位').fill('');
    await page.getByText('1 / 2').waitFor({ state: 'visible', timeout: 3000 });
    await page.waitForTimeout(450);

    // Click multiple different jobs on Page 1 and confirm JobDetailPane switches each time
    const firstCardTitle = (await page.locator('aside div[draggable="true"]').nth(0).innerText()).split('\n')[0]?.trim() || '';
    const secondCardTitle = (await page.locator('aside div[draggable="true"]').nth(1).innerText()).split('\n')[0]?.trim() || '';
    expect(firstCardTitle).not.toBe(secondCardTitle);

    await page.locator('aside div[draggable="true"]').nth(0).click();
    await page.locator('main h1').getByText(firstCardTitle).waitFor({ state: 'visible', timeout: 3000 });

    await page.locator('aside div[draggable="true"]').nth(1).click();
    await page.locator('main h1').getByText(secondCardTitle).waitFor({ state: 'visible', timeout: 3000 });

    // Flip to Page 2, click a Page 2 job, verify detail pane updates, and test Ctrl+A
    await page.getByRole('button', { name: '下一页' }).click();
    await page.getByText('2 / 2').waitFor({ state: 'visible', timeout: 3000 });
    await page.waitForTimeout(450);
    const secondPageFirstTitle = await page.locator('aside').locator('div[draggable="true"]').first().innerText();
    await page.locator('aside').locator('div[draggable="true"]').first().click();
    const firstLine = secondPageFirstTitle.split('\n')[0]?.trim() || '';
    if (firstLine) {
      await page.locator('main h1').getByText(firstLine).waitFor({ state: 'visible', timeout: 3000 });
    }
    await page.getByRole('button', { name: 'Ctrl+A 全选' }).click();
    await page.getByRole('button', { name: '批量直投 (5)' }).waitFor({ state: 'visible' });

    // Switch to 已下架 filter and verify clicking archived job opens its detail
    await page.getByRole('button', { name: '已下架 1' }).click();
    await page.waitForTimeout(400);
    await page.locator('aside').getByText('已下架测试岗').first().click();
    await page.locator('main h1').getByText('已下架测试岗').waitFor({ state: 'visible', timeout: 3000 });
    await page.locator('main').getByText('岗位已关闭').first().waitFor({ state: 'visible' });

    // 5. Switch back to 精选直投 (tab switch auto-clears selection) and dislike recommended job
    await page.getByRole('button', { name: '精选直投' }).click();
    const cardCheckbox = page.locator('aside .ms-card-checkbox').first();
    await cardCheckbox.waitFor({ state: 'visible', timeout: 5000 });
    await cardCheckbox.click();
    await page.getByRole('button', { name: '不感兴趣' }).click();
    await page.getByRole('button', { name: '外包' }).click();

    expect(pageErrors).toEqual([]);
    await context.close();
  }, 45000);
});
