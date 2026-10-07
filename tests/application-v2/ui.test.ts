import { expect, it } from 'vitest';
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

it('renders the actual review and requires the second confirmation before HTTP authorization', async () => {
  const f = setup();
  const m = model();
  const ns = new NotificationService(f.service);
  const origins: string[] = [];
  const runtime = new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {});
  const app = createApp({
    service: f.service,
    scheduler: new Scheduler(runtime, f.service, source, 'fixture', ns),
    events: new AgentEvents(),
    model: m,
    notifications: ns,
    origins,
    rootToken: 'ui-test',
    backup: async () => 'fixture',
  });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Backend address unavailable');
  const vite = await createServer({
    configFile: 'apps/web/vite.config.ts',
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      proxy: { '/api': `http://127.0.0.1:${address.port}` },
    },
  });
  try {
    await f.ready();
    await vite.listen();
    const frontend = vite.httpServer!.address();
    if (!frontend || typeof frontend === 'string') throw new Error('Frontend address unavailable');
    const url = `http://127.0.0.1:${frontend.port}`;
    origins.push(url);
    const page = await browser.newPage();
    await page.goto(url);
    await page.getByText('本次申请材料', { exact: true }).waitFor();
    await page.getByRole('heading', { name: '网页实际审阅 · READY' }).waitFor();
    expect(f.repo.list('authorization')).toHaveLength(0);
    await page.getByRole('button', { name: '确认并提交', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '确认并授权提交本次申请' });
    await dialog.waitFor();
    expect(f.repo.list('authorization')).toHaveLength(0);
    await dialog.getByRole('button', { name: '确认并提交', exact: true }).click();
    await expect.poll(() => f.repo.list('authorization').length).toBe(1);
    expect(f.repo.list('card')[0].status).toBe('ANSWERED');
    expect(f.browser.clicks).toBe(0);
  } finally {
    await browser.close();
    await vite.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    f.store.close();
  }
}, 60000);
