import { expect, it, vi } from 'vitest';
import { setup } from './helpers.js';
import { command, model, source } from '../fixtures/helpers.js';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { activatedStateSchema } from '../../packages/contracts/src/api/application-v2.js';

it('refreshes an expired unconfirmed card through the existing authenticated resume endpoint with no model or writes', async () => {
  const f = setup('REVALIDATE_UNCHANGED');
  try {
    const { review } = await f.ready();
    f.store.put('workItem', { ...f.work, status: 'WAITING_INPUT' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(review.expiresAt));
    const m = model();
    const modelCall = vi.spyOn(m, 'complete');
    const notifications = new NotificationService(f.service);
    const runtime = new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {});
    const app = createApp({
      service: f.service,
      scheduler: new Scheduler(runtime, f.service, source, 'fixture', notifications),
      events: new AgentEvents(),
      model: m,
      notifications,
      origins: ['http://localhost:4317'],
      rootToken: 'test',
      backup: async () => 'fixture',
    });
    const bootstrap = await app.request('/api/v1/devices/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const headers = {
      Authorization: `Bearer ${(await bootstrap.json()).data.token}`,
      'Content-Type': 'application/json',
    };
    const observe = vi.spyOn(f.browser, 'observe');
    const fill = vi.spyOn(f.browser, 'fill');
    const route = `/api/v1/tasks/${f.task.id}/resume-browser`;
    const body = JSON.stringify(command({}, f.service.require('task', f.task.id).version));
    expect((await app.request(route, { method: 'POST', body })).status).toBe(401);
    expect((await app.request(route, { method: 'POST', headers, body })).status).toBe(200);
    expect((await app.request(route, { method: 'POST', headers, body })).status).toBe(200);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(fill).not.toHaveBeenCalled();
    expect(modelCall).not.toHaveBeenCalled();
    expect(f.repo.list('authorization')).toHaveLength(0);
    expect(f.service.require('workItem', f.work.id).status).toBe('WAITING_INPUT');
    const state = activatedStateSchema.parse(
      (await (await app.request('/api/v1/system/state', { headers })).json()).data,
    );
    expect(state.applicationV2?.reviewValidity.find((v) => v.reviewId === review.id)?.status).toBe(
      'REVALIDATION_REQUIRED',
    );
    expect(state.applicationV2?.cards.filter((c) => c.status === 'OPEN')).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    f.store.close();
  }
});
