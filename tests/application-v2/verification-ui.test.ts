import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'vite';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright-core';
import { setup } from './helpers.js';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { model, source } from '../fixtures/helpers.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';
import { DomainError } from '../../packages/domain/src/common.js';
it('uses the local secret input, clears it on send, polls without overlap and stops after success', async () => {
  const f = setup(), m = model(), ns = new NotificationService(f.service), origins: string[] = [];
  const app = createApp({ service: f.service, scheduler: new Scheduler(new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {}), f.service, source, 'fixture', ns),
    events: new AgentEvents(), model: m, notifications: ns, origins, rootToken: 'test', backup: async () => 'fixture' });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address');
  const vite = await createServer({ configFile: 'apps/web/vite.config.ts', server: { host: '127.0.0.1', port: 0, strictPort: false, proxy: { '/api': `http://127.0.0.1:${address.port}` } } });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const { input } = await f.authorize(), challengeId = randomUUID();
    let clicks = 0;
    Object.assign(f.browser, {
      verificationChallenge: async () => ({ id: challengeId }),
      continueVerification: async (request: { code: string }, _signal: unknown, beforeClick: () => void) => {
        if (request.code !== 'A1B2C3D4') throw new DomainError('VERIFICATION_CODE_INVALID', '验证码错误', 409);
        beforeClick(); clicks++;
        f.browser.evidence = [{ kind: 'CONFIRMATION_PAGE', pageUrl: input.binding.pageUrl, observedAt: new Date().toISOString(), text: 'Thank you for applying' }];
      },
    });
    await f.run('submit_application_form', input);
    let active = 0, maxActive = 0;
    const verify = f.app.verifyBrowserSubmission.bind(f.app);
    const polling = vi.spyOn(f.app, 'verifyBrowserSubmission').mockImplementation(async (...args) => {
      active++; maxActive = Math.max(maxActive, active);
      try { return await verify(...args); } finally { active--; }
    });
    await vite.listen();
    const frontend = vite.httpServer!.address(); if (!frontend || typeof frontend === 'string') throw new Error('fixture frontend');
    const url = `http://127.0.0.1:${frontend.port}`; origins.push(url);
    const page = await browser.newPage(); await page.goto(url);
    await page.locator('button.subject').filter({ hasText: '等待提交确认' }).click();
    // Password inputs have no implicit textbox role.
    const secret = page.getByLabel('邮箱验证码');
    await secret.waitFor();
    await expect.poll(() => polling.mock.calls.length, { timeout: 12000 }).toBeGreaterThan(0);
    await secret.fill('Z9Y8X7W6');
    await page.getByRole('button', { name: '验证并继续提交', exact: true }).click();
    await expect.poll(() => secret.inputValue()).toBe('');
    expect(clicks).toBe(0);
    await page.getByRole('button', { name: '验证并继续提交', exact: true }).waitFor({ state: 'visible' });
    await secret.fill('A1B2C3D4');
    await page.getByRole('button', { name: '验证并继续提交', exact: true }).click();
    await expect.poll(() => f.store.list('application').length).toBe(1);
    await expect.poll(() => secret.count()).toBe(0);
    expect(clicks).toBe(1); expect(maxActive).toBe(1);
    const count = polling.mock.calls.length;
    // Observe beyond one polling interval to verify that completion cancelled it.
    await new Promise(resolve => setTimeout(resolve, 5500));
    expect(polling.mock.calls.length).toBe(count);
    expect(JSON.stringify(f.app.state())).not.toMatch(/A1B2C3D4|Z9Y8X7W6/);
  } finally {
    await browser.close(); await vite.close();
    await new Promise<void>(resolve => server.close(() => resolve())); f.store.close(); vi.restoreAllMocks();
  }
}, 60000);

it('shows unresolved submission instead of a model queue and blocks conversation after an interrupted verification', async () => {
  const f = setup(), m = model(), ns = new NotificationService(f.service), origins: string[] = [];
  const app = createApp({ service: f.service, scheduler: new Scheduler(new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {}), f.service, source, 'fixture', ns),
    events: new AgentEvents(), model: m, notifications: ns, origins, rootToken: 'test', backup: async () => 'fixture' });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address');
  const vite = await createServer({ configFile: 'apps/web/vite.config.ts', server: { host: '127.0.0.1', port: 0, strictPort: false, proxy: { '/api': `http://127.0.0.1:${address.port}` } } });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const { input } = await f.authorize(), challengeId = randomUUID();
    Object.assign(f.browser, {
      verificationChallenge: async () => ({ id: challengeId }),
      continueVerification: async (_request: unknown, _signal: unknown, beforeClick: () => void) => {
        beforeClick(); throw new DomainError('VERIFICATION_INTERRUPTED', '验证执行中断');
      },
    });
    f.store.put('workItem', { ...f.service.require('workItem', f.work.id), status: 'RUNNING' });
    await f.run('submit_application_form', input);
    await vite.listen();
    const frontend = vite.httpServer!.address(); if (!frontend || typeof frontend === 'string') throw new Error('fixture frontend');
    const url = `http://127.0.0.1:${frontend.port}`; origins.push(url);
    const page = await browser.newPage(); let chatRequests = 0;
    page.on('request', request => { if (request.url().endsWith('/sessions/messages')) chatRequests++; });
    await page.goto(url);
    await page.locator('button.subject').filter({ hasText: '等待提交确认' }).click();
    await expect.poll(() => page.getByText('工作已排队，等待模型连接验证', { exact: true }).count()).toBe(0);
    expect(await page.getByText('先连接你的模型', { exact: true }).count()).toBe(0);
    await page.getByRole('textbox', { name: '对话验证码', exact: true }).fill('A1B2C3D4');
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    await expect.poll(() => page.locator('.compose-context').innerText()).toContain('提交结果待核实，请先核实网站结果');
    expect(await page.getByRole('textbox', { name: '对话输入', exact: true }).isEnabled()).toBe(false);
    expect(await page.getByRole('button', { name: '发送补充', exact: true }).isEnabled()).toBe(false);
    expect(await page.getByRole('button', { name: '我已在浏览器完成，核实结果', exact: true }).isEnabled()).toBe(true);
    expect(await page.getByText('工作已排队，等待模型连接验证', { exact: true }).count()).toBe(0);
    expect(f.store.list('application')).toHaveLength(0);
    expect(chatRequests).toBe(0);
    expect(JSON.stringify(f.app.state())).not.toContain('A1B2C3D4');
  } finally {
    await browser.close(); await vite.close();
    await new Promise<void>(resolve => server.close(() => resolve())); f.store.close();
  }
}, 60000);
