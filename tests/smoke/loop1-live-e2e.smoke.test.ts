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

const apiKey = (process.env.TEST_MODEL_API_KEY || '').trim();
const baseUrl = (process.env.TEST_MODEL_BASE_URL || '').trim();
const modelName = (process.env.TEST_MODEL_NAME || '').trim();
const protocol = (process.env.TEST_MODEL_PROTOCOL || 'Response') as
  | 'Response'
  | 'Chat-Completetions'
  | 'Anthropic Messeages';

const hasLiveModel = Boolean(apiKey && baseUrl && modelName);

describe.skipIf(!hasLiveModel)('Loop 1: Live Playwright + Real Server + Real LLM E2E', () => {
  let tempDir: string;
  let dbPath: string;
  let store: SqliteStore;
  let apiServer: ReturnType<typeof serve>;
  let apiPort = 0;
  let viteServer: ViteDevServer;
  let browser: Browser;
  let webUrl = '';

  const startApiServer = async (port = 0) => {
    store = new SqliteStore(dbPath);
    const app = createServerApp({ store });
    apiServer = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
    await new Promise<void>((res) => apiServer.once('listening', () => res()));
    const addr = apiServer.address();
    if (!addr || typeof addr === 'string') throw new Error('API server bind failed');
    apiPort = addr.port;
  };

  const stopApiServer = async () => {
    await new Promise<void>((res) => apiServer.close(() => res()));
    store.close();
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'paochi-live-e2e-'));
    dbPath = join(tempDir, 'live.sqlite');

    await startApiServer(0);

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
    if (!viteAddr || typeof viteAddr === 'string') throw new Error('Vite server bind failed');
    webUrl = `http://127.0.0.1:${viteAddr.port}`;

    try {
      browser = await chromium.launch({ headless: true });
    } catch {
      browser = await chromium.launch({ channel: 'msedge', headless: true });
    }
  }, 60000);

  afterAll(async () => {
    await browser?.close();
    await viteServer?.close();
    try {
      apiServer?.close();
    } catch {}
    try {
      store?.close();
    } catch {}
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it('configures real LLM in UI, chats with MainAgent, updates Preference, survives server restart, and recalls memory', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    await page.goto(webUrl, { waitUntil: 'networkidle' });

    // 1. Configure real LLM through bottom-left AccountCard -> AI 配置
    await page.getByLabel('设置').click();
    await page.getByRole('menuitem', { name: 'AI 配置' }).click();
    await page.getByLabel('模型协议').selectOption(protocol);
    await page.getByLabel('模型名称').fill(modelName);
    await page.getByLabel('API Base URL').fill(baseUrl);
    await page.getByLabel('API Key').fill(apiKey);
    await page.getByRole('button', { name: '保存模型配置' }).click();
    await page.getByText('已连接').waitFor({ timeout: 5000 });

    // 2. Sync Resume & Preference in 记忆档案
    await page.getByRole('button', { name: '记忆档案' }).click();
    await page.getByLabel('求职偏好 (Preference)').fill('期望城市上海，薪资 30k 以上');
    await page.getByLabel('个人简历 (Resume)').fill('6年 React 19 + TypeScript 高级前端，专注 AI 工作台架构');
    await page.getByRole('button', { name: '同步记忆档案' }).click();
    await page.getByText('已同步').waitFor({ timeout: 5000 });
    await page.getByLabel('关闭设置').click();

    // 3. Send real message to MainAgent -> must NOT say "尚未配置 AI 模型"
    const collapsedInput = page.getByLabel('Agent 对话输入');
    await collapsedInput.fill('请帮我把求职偏好更新为：期望城市上海，拒绝外包，薪资底线 38k 以上。');
    await collapsedInput.press('Enter');

    await page.getByLabel('收起底仓').waitFor({ timeout: 5000 });
    await page.waitForFunction(
      () => {
        const text = document.querySelector('section')?.textContent ?? '';
        return text.includes('已更新求职偏好') || text.includes('38');
      },
      { timeout: 60000 },
    );
    const sectionText1 = (await page.locator('section').textContent()) ?? '';
    expect(sectionText1).not.toContain('尚未配置 AI 模型');

    // 4. Simulate full backend server restart on same port & same SQLite file!
    await stopApiServer();
    await startApiServer(apiPort);

    // 5. Reload browser and chat WITHOUT re-configuring model -> proves SQLite model persistence + memory recall!
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByLabel('展开对话').click();
    const expandedInput = page.getByLabel('Agent 输入');
    await expandedInput.fill('我刚刚更新的薪资底线是多少？简短回答数字即可。');
    await expandedInput.press('Enter');

    await page.waitForFunction(
      () => {
        const bubbles = Array.from(document.querySelectorAll('section div'));
        const texts = bubbles.map((el) => el.textContent ?? '');
        return texts.some((t) => t.includes('38') && !t.includes('请帮我把求职偏好更新为') && !t.includes('刚刚更新的薪资底线'));
      },
      { timeout: 60000 },
    );
    const sectionText2 = (await page.locator('section').textContent()) ?? '';
    expect(sectionText2).not.toContain('尚未配置 AI 模型');

    await page.close();
  }, 150000);
});
