import { createServer as createHttpServer, type Server as NodeHttpServer } from 'node:http';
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

describe('Loop 1: Playwright Web E2E & Interactions', () => {
  let tempDir: string;
  let store: SqliteStore;
  let mockOpenAiServer: NodeHttpServer;
  let apiServer: ReturnType<typeof serve>;
  let viteServer: ViteDevServer;
  let browser: Browser;
  let webUrl = '';
  let mockOpenAiUrl = '';

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'paochi-e2e-'));
    store = new SqliteStore(join(tempDir, 'e2e.sqlite'));

    // Local OpenAI-compatible mock server so ModelPort executes real HTTP calls
    let turnCounter = 0;
    let mockDelayMs = 0;
    mockOpenAiServer = createHttpServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        turnCounter += 1;
        const currentTurn = turnCounter;
        const sendReply = () => {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              id: `chatcmpl-${currentTurn}`,
              object: 'chat.completion',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: `第 ${currentTurn} 轮真实链路回复：已结合记忆档案完成分析。`,
                  },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
        };
        const delay = body.includes('全栈开发也可以接受') ? 3200 : 0;
        if (delay > 0) {
          setTimeout(sendReply, delay);
        } else {
          sendReply();
        }
      });
    });

    await new Promise<void>((resolveListen) => {
      mockOpenAiServer.listen(0, '127.0.0.1', () => resolveListen());
    });
    const openAiAddr = mockOpenAiServer.address();
    if (!openAiAddr || typeof openAiAddr === 'string') throw new Error('Mock OpenAI bind failed');
    mockOpenAiUrl = `http://127.0.0.1:${openAiAddr.port}/v1`;

    const app = createServerApp({ store });
    apiServer = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolveApi) => {
      apiServer.once('listening', () => resolveApi());
    });
    const apiAddr = apiServer.address();
    if (!apiAddr || typeof apiAddr === 'string') throw new Error('API server bind failed');
    const apiBaseUrl = `http://127.0.0.1:${apiAddr.port}`;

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
    if (!viteAddr || typeof viteAddr === 'string') throw new Error('Vite server bind failed');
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
    if (apiServer && 'closeAllConnections' in apiServer) {
      (apiServer as { closeAllConnections: () => void }).closeAllConnections();
    }
    apiServer?.close();
    mockOpenAiServer?.closeAllConnections?.();
    mockOpenAiServer?.close();
    store?.close();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }, 30000);

  it('completes settings config, memory sync, send-to-expand, 4-turn folding, anchor jump, left rail collapse, and reload persistence', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    await page.goto(webUrl, { waitUntil: 'networkidle' });

    // 1. Clicking bottom input alone must NOT expand the drawer
    const collapsedInput = page.getByLabel('Agent 对话输入');
    await collapsedInput.click();
    expect(await page.getByLabel('收起底仓').count()).toBe(0);

    // 2. Register account (AuthModal may already be open due to guest gate on input click)
    if (!(await page.getByRole('button', { name: '注册' }).isVisible())) {
      await page.getByLabel('点击登录').click();
    }
    await page.getByRole('button', { name: '注册' }).click();
    await page.getByLabel('用户名').fill('linzhixing');
    await page.getByLabel('密码').fill('password123');
    await page.getByRole('button', { name: '注册并登录' }).click();
    await page.getByLabel('linzhixing').waitFor({ timeout: 5000 });

    await page.getByLabel('设置').click();
    await page.getByRole('menuitem', { name: 'AI 配置' }).click();
    await page.getByLabel('API Base URL').fill(mockOpenAiUrl);
    await page.getByLabel('API Key').fill('sk-e2e-test-key');
    await page.getByRole('button', { name: '保存模型配置' }).click();
    await page.getByText('已连接').waitFor({ timeout: 5000 });

    await page.getByRole('button', { name: '记忆档案' }).click();
    await page.getByLabel('求职偏好 (Preference)').fill('只看上海 AI 工作台团队');
    await page.getByLabel('个人简历 (Resume)').fill('7年 React 19 + TypeScript 架构经验');
    await page.getByRole('button', { name: '同步记忆档案' }).click();
    await page.getByText('已同步').waitFor({ timeout: 5000 });
    await page.getByLabel('关闭设置').click();

    // 3. Send 4 turns via Enter -> expands on send, folds older turns, shows anchor rail
    for (let i = 1; i <= 4; i += 1) {
      const input = i === 1 ? page.getByLabel('Agent 对话输入') : page.getByLabel('Agent 输入');
      await input.fill(`第 ${i} 轮讨论：测试长对话`);
      await input.press('Enter');
      await page.getByText(`第 ${i} 轮真实链路回复`).waitFor({ timeout: 8000 });
    }

    await page.getByLabel('收起底仓').waitFor({ timeout: 3000 });
    const anchorRail = page.getByLabel('对话锚点轨');
    await anchorRail.waitFor({ timeout: 3000 });
    expect(await anchorRail.locator('button').count()).toBe(4);

    // Older turn 1 should be collapsed into a clickable summary pill; clicking anchor dot 1 jumps & expands it
    await anchorRail.locator('button').first().click();
    await page.getByText('第 1 轮真实链路回复').waitFor({ timeout: 3000 });

    // 4. Left rail collapse handle on divider
    const aside = page.locator('aside').first();
    expect(await aside.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(250);
    await page.getByLabel('折叠侧栏').click();
    await page.waitForTimeout(260);
    expect(await aside.evaluate((el) => el.getBoundingClientRect().width)).toBe(0);
    await page.getByLabel('折叠侧栏').click();
    await page.waitForTimeout(260);
    expect(await aside.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(250);

    // 5. Reload page and verify SQLite persistence + Auth session cookie persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByLabel('linzhixing').waitFor({ timeout: 5000 });
    await page.getByLabel('展开对话').click();
    await page.getByText('第 4 轮真实链路回复').waitFor({ timeout: 5000 });

    await page.getByLabel('设置').click();
    await page.getByRole('menuitem', { name: '记忆档案' }).click();
    expect(await page.getByLabel('求职偏好 (Preference)').inputValue()).toBe('只看上海 AI 工作台团队');
    expect(await page.getByLabel('个人简历 (Resume)').inputValue()).toBe('7年 React 19 + TypeScript 架构经验');
    await page.getByLabel('关闭设置').click();

    // 6. Logout via AccountCard menu
    await page.getByLabel('设置').click();
    await page.getByRole('menuitem', { name: '退出登录' }).click();
    await page.getByLabel('点击登录').waitFor({ timeout: 5000 });

    await page.close();
  }, 45000);

  it('does not duplicate pending user message during SyncSubscriber polling for user test/test123', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    await page.goto(webUrl, { waitUntil: 'networkidle' });

    // Register test / test123
    await page.getByLabel('点击登录').click();
    await page.getByRole('button', { name: '注册' }).click();
    await page.getByLabel('用户名').fill('test');
    await page.getByLabel('密码').fill('test123');
    await page.getByRole('button', { name: '注册并登录' }).click();
    await page.getByLabel('test').waitFor({ timeout: 5000 });

    // Configure slow model (3200ms > 2500ms SyncSubscriber interval)
    await page.getByLabel('设置').click();
    await page.getByRole('menuitem', { name: 'AI 配置' }).click();
    await page.getByLabel('API Base URL').fill(mockOpenAiUrl);
    await page.getByLabel('API Key').fill('sk-test-slow-key');
    await page.getByRole('button', { name: '保存模型配置' }).click();
    await page.getByText('已连接').waitFor({ timeout: 5000 });
    await page.getByLabel('关闭设置').click();

    const input = page.getByLabel('Agent 对话输入');
    await input.fill('全栈开发也可以接受');
    await input.press('Enter');
    await page.getByLabel('收起底仓').waitFor({ timeout: 3000 });
    await page.getByLabel('思考状态').waitFor({ timeout: 2000 });

    // Wait past one SyncSubscriber tick (2800ms) while the 3200ms LLM reply is still pending
    await page.waitForTimeout(2800);
    expect(await page.locator('section').getByText('全栈开发也可以接受', { exact: true }).count()).toBe(1);

    // Wait for delayed assistant reply to finish, then confirm still exactly 1 user bubble and pulse disappears
    await page.getByText('第 5 轮真实链路回复').waitFor({ timeout: 5000 });
    expect(await page.locator('section').getByText('全栈开发也可以接受', { exact: true }).count()).toBe(1);
    expect(await page.getByLabel('思考状态').count()).toBe(0);

    await page.close();
  }, 45000);
});
