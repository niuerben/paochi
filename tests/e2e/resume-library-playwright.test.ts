import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import react from '@vitejs/plugin-react';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium, type Browser } from 'playwright-core';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

const USER_REAL_PDF = 'D:\\1_深圳技术大学\\2026-09\\王正-深圳技术大学-Agent 开发-2028届.pdf';

describe('Resume Library: Playwright E2E (Upload Once, Upload Multiple, Set Primary, Drag Reorder, Delete)', () => {
  let tempDir: string;
  let store: SqliteStore;
  let apiServer: ReturnType<typeof serve>;
  let viteServer: ViteDevServer;
  let browser: Browser;
  let webUrl = '';
  let samplePdfPath1 = '';
  let samplePdfPath2 = '';

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'paochi-e2e-resume-'));
    store = new SqliteStore(join(tempDir, 'e2e.sqlite'));

    // Prepare 1st PDF (user's real PDF if available, else synthetic) and 2nd PDF
    if (existsSync(USER_REAL_PDF)) {
      samplePdfPath1 = USER_REAL_PDF;
    } else {
      const doc1 = await PDFDocument.create();
      const p1 = doc1.addPage([595, 842]);
      const f1 = await doc1.embedFont(StandardFonts.Helvetica);
      p1.drawText('Wang Zheng Agent Developer LLM RAG TypeScript', { x: 50, y: 750, size: 12, font: f1 });
      samplePdfPath1 = join(tempDir, '王正-深圳技术大学-Agent 开发-2028届.pdf');
      writeFileSync(samplePdfPath1, await doc1.save());
    }

    const doc2 = await PDFDocument.create();
    const p2 = doc2.addPage([595, 842]);
    const f2 = await doc2.embedFont(StandardFonts.Helvetica);
    p2.drawText('Senior Frontend React TypeScript Vite Electron Architect', { x: 50, y: 750, size: 12, font: f2 });
    samplePdfPath2 = join(tempDir, 'frontend_arch_v2.pdf');
    writeFileSync(samplePdfPath2, await doc2.save());

    const app = createServerApp({ store, model: null, resumeDir: join(tempDir, 'resumes') });
    apiServer = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => apiServer.once('listening', () => r()));
    const apiAddr = apiServer.address();
    if (!apiAddr || typeof apiAddr === 'string') throw new Error('API bind failed');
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

  it('supports upload once, upload multiple, set primary, drag reorder, and delete with real PDF', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(webUrl, { waitUntil: 'networkidle' });

    // Register & login test / test123
    await page.getByLabel('Agent 对话输入').click();
    await page.getByRole('button', { name: '注册' }).click();
    await page.getByLabel('用户名').fill('test');
    await page.getByLabel('密码').fill('test123');
    await page.locator('form button[type="submit"]').click();
    await page.getByText('test', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });

    // Open 简历库 via bottom-left `···` menu
    await page.getByLabel('设置').click();
    await page.getByRole('menuitem', { name: '简历库' }).click();
    const dialog = page.getByRole('dialog', { name: '简历库' });
    await dialog.waitFor({ state: 'visible' });

    // Empty state: center button is "上传 PDF 文件", NO duplicate top-right "上传 PDF" button
    await dialog.getByRole('button', { name: '上传 PDF 文件' }).waitFor({ state: 'visible' });
    expect(await dialog.getByRole('button', { name: '上传 PDF', exact: true }).count()).toBe(0);

    // 1. Upload once (real PDF) -> renders pure white Canvas + selectable TextLayer (no iframe)
    const fileInput = dialog.locator('input[type="file"]');
    await fileInput.setInputFiles(samplePdfPath1);
    await dialog.getByText('王正-深圳技术大学-Agent 开发-2028届.pdf').first().waitFor({ state: 'visible', timeout: 10000 });
    expect(await dialog.locator('span[title="主用简历"]').count()).toBe(1);
    await dialog.locator('[data-testid="pdf-paper-page"] canvas').first().waitFor({ state: 'visible', timeout: 10000 });
    expect(await dialog.locator('[data-testid="pdf-paper-page"] .textLayer').count()).toBeGreaterThanOrEqual(1);
    expect(await dialog.locator('iframe').count()).toBe(0);
    // Now top-right "上传 PDF" button appears
    await dialog.getByRole('button', { name: '上传 PDF', exact: true }).waitFor({ state: 'visible' });

    // 2. Upload multiple (2nd PDF) -> becomes new #1 primary & auto-selected in preview
    await fileInput.setInputFiles(samplePdfPath2);
    await dialog.getByText('frontend_arch_v2.pdf').first().waitFor({ state: 'visible', timeout: 10000 });
    const cards = dialog.locator('div[draggable="true"]');
    expect(await cards.count()).toBe(2);
    expect(await cards.nth(0).innerText()).toContain('frontend_arch_v2.pdf');

    // 2b. Side-by-side direct PDF compare (NO AI diff card, renders 2 white PDF paper panes)
    await dialog.getByLabel('对比两份').check();
    await dialog.locator('[data-testid="resume-compare-split"]').waitFor({ state: 'visible', timeout: 10000 });
    await dialog.locator('[data-testid="compare-pane-A"] [data-testid="pdf-paper-page"] canvas').first().waitFor({ state: 'visible', timeout: 10000 });
    await dialog.locator('[data-testid="compare-pane-B"] [data-testid="pdf-paper-page"] canvas').first().waitFor({ state: 'visible', timeout: 10000 });
    expect(await dialog.getByText('核心差异').count()).toBe(0);
    expect(await dialog.getByText('投递建议：').count()).toBe(0);
    await dialog.getByLabel('标出文字差异').check();
    await page.waitForTimeout(300);
    await dialog.getByLabel('对比两份').uncheck();

    // 3. Set primary (置顶简历): hover #2 and click "设为主用"
    await cards.nth(1).hover();
    await cards.nth(1).getByRole('button', { name: '设为主用' }).click();
    await page.waitForTimeout(400);
    expect(await cards.nth(0).innerText()).toContain('王正-深圳技术大学-Agent 开发-2028届.pdf');
    expect(await cards.nth(0).locator('span[title="主用简历"]').count()).toBe(1);

    // 4. Drag reorder (拖拽简历顺序): drag #2 onto #1 -> #2 moves to top and becomes primary
    await cards.nth(1).dragTo(cards.nth(0));
    await page.waitForTimeout(400);
    expect(await cards.nth(0).innerText()).toContain('frontend_arch_v2.pdf');
    expect(await cards.nth(0).locator('span[title="主用简历"]').count()).toBe(1);

    // 5. Delete resume (删除简历): hover #1 -> click "移除" -> click "确认移除"
    await cards.nth(0).hover();
    await cards.nth(0).getByRole('button', { name: '移除' }).click();
    await cards.nth(0).getByRole('button', { name: '确认移除' }).click();
    await page.waitForTimeout(400);
    expect(await cards.count()).toBe(1);
    expect(await cards.nth(0).innerText()).toContain('王正-深圳技术大学-Agent 开发-2028届.pdf');
    expect(await cards.nth(0).locator('span[title="主用简历"]').count()).toBe(1);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors.filter((e) => e.includes('Maximum update depth') || e.includes('_zod'))).toEqual([]);
    await context.close();
  }, 60000);
});
