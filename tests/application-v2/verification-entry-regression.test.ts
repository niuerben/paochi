import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'vite';
import { serve } from '@hono/node-server';
import { chromium, type Page } from 'playwright-core';
import { setup } from './helpers.js';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { model, source } from '../fixtures/helpers.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';

async function withUI(run: (f: ReturnType<typeof setup>, page: Page,
  control: { release(): void; started: Promise<void>; changeChallenge(): void;
    sent: Array<{ code: string }>; chats: string[]; active: () => number }) => Promise<void>) {
  const f = setup(), m = model(), notifications = new NotificationService(f.service), origins: string[] = [];
  const app = createApp({ service: f.service,
    scheduler: new Scheduler(new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {}), f.service, source, 'fixture', notifications),
    events: new AgentEvents(), model: m, notifications, origins, rootToken: 'test', backup: async () => 'fixture' });
  const api = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!api.listening) await new Promise<void>(resolve => api.once('listening', resolve));
  const address = api.address(); if (!address || typeof address === 'string') throw new Error('fixture address');
  const vite = await createServer({ configFile: 'apps/web/vite.config.ts', server: { host: '127.0.0.1', port: 0,
    strictPort: false, proxy: { '/api': `http://127.0.0.1:${address.port}` } } });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  let release!: () => void, entered!: () => void, active = 0;
  const gate = new Promise<void>(resolve => release = resolve), started = new Promise<void>(resolve => entered = resolve);
  const sent: Array<{ code: string }> = [], chats: string[] = [];
  try {
    const { input } = await f.authorize();
    let challengeId = randomUUID();
    Object.assign(f.browser, {
      verificationChallenge: async () => ({ id: challengeId }),
      continueVerification: async (request: { code: string }, _signal: unknown, beforeClick: () => void) => {
        expect(active).toBe(0);
        sent.push({ code: request.code }); beforeClick();
        f.browser.evidence = [{ kind: 'CONFIRMATION_PAGE', pageUrl: input.binding.pageUrl,
          observedAt: new Date().toISOString(), text: 'Thank you for applying' }];
      },
    });
    await f.run('submit_application_form', input);
    const verify = f.app.verifyBrowserSubmission.bind(f.app);
    let held = false;
    vi.spyOn(f.app, 'verifyBrowserSubmission').mockImplementation(async (...args) => {
      active++;
      try {
        if (!held) { held = true; entered(); await gate; }
        return await verify(...args);
      } finally { active--; }
    });
    await vite.listen();
    const frontend = vite.httpServer!.address(); if (!frontend || typeof frontend === 'string') throw new Error('fixture frontend');
    const url = `http://127.0.0.1:${frontend.port}`; origins.push(url);
    const page = await browser.newPage();
    page.on('request', request => { if (request.url().endsWith('/sessions/messages')) chats.push(request.postData() || ''); });
    await page.goto(url);
    await page.locator('button.subject').filter({ hasText: '等待提交确认' }).click();
    await page.getByLabel('邮箱验证码', { exact: true }).waitFor();
    await started;
    await run(f, page, { release, started, changeChallenge: () => { challengeId = randomUUID(); }, sent, chats, active: () => active });
  } finally {
    release();
    await browser.close(); await vite.close();
    await new Promise<void>(resolve => api.close(() => resolve()));
    f.store.close(); vi.restoreAllMocks();
  }
}
it.each(['panel', 'conversation'])('%s waits for polling, trims codes and sends once despite duplicate clicks', async entry => {
  await withUI(async (f, page, control) => {
    const input = entry === 'panel' ? page.getByLabel('邮箱验证码', { exact: true }) : page.getByRole('textbox', { name: '对话验证码', exact: true });
    const button = page.getByRole('button', { name: entry === 'panel' ? '验证并继续提交' : '发送验证码', exact: true });
    await input.fill(' A1B2C3D4 ');
    await button.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect.poll(() => input.inputValue()).toBe('');
    expect(control.sent).toEqual([]);
    expect(control.active()).toBe(1);
    control.release();
    await expect.poll(() => f.store.list('application').length).toBe(1);
    expect(control.sent).toEqual([{ code: 'A1B2C3D4' }]);
    expect(control.chats).toEqual([]);
    expect(JSON.stringify(f.app.state()) + JSON.stringify(f.store.db.prepare('SELECT * FROM operations').all()) +
      JSON.stringify(f.store.db.prepare('SELECT data FROM events').all())).not.toContain('A1B2C3D4');
  });
}, 30000);
it.each(['success', 'changed challenge'])('does not send an old code when the pending poll reports %s', async outcome => {
  await withUI(async (f, page, control) => {
    const input = page.getByLabel('邮箱验证码', { exact: true });
    await input.fill('A1B2C3D4');
    await page.getByRole('button', { name: '验证并继续提交', exact: true }).click();
    await expect.poll(() => input.inputValue()).toBe('');
    if (outcome === 'success') f.browser.evidence = [{ kind: 'CONFIRMATION_PAGE', pageUrl: f.browser.observation.binding.pageUrl,
      observedAt: new Date().toISOString(), text: 'Thank you for applying' }];
    else control.changeChallenge();
    control.release();
    await expect.poll(() => page.getByRole('alert').innerText()).toContain(
      outcome === 'success' ? '网站已确认提交，无需再发送验证码' : '验证码挑战已变化，请核对当前结果后重新输入');
    expect(control.sent).toEqual([]); expect(control.chats).toEqual([]);
    if (outcome === 'success') await expect.poll(() => f.store.list('application').length).toBe(1);
    else {
      await expect.poll(() => input.isEnabled()).toBe(true);
      await input.fill('A1B2C3D4');
      await page.getByRole('button', { name: '验证并继续提交', exact: true }).click();
      await expect.poll(() => f.store.list('application').length).toBe(1);
      expect(control.sent).toHaveLength(1);
    }
  });
}, 30000);
