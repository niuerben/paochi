import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from './helpers.js';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { model, source } from '../fixtures/helpers.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';
import { PaochiClient } from '../../packages/sdk/src/index.js';
import { vi } from 'vitest';
const stores: Array<{ close(): void }> = [];
afterEach(() => { stores.splice(0).forEach(s => s.close()); vi.restoreAllMocks(); });
it('requires device authentication, bypasses command receipts for OTPs and returns sanitized local results', async () => {
  const f = setup(); stores.push(f.store);
  const { input } = await f.authorize(), challengeId = randomUUID();
  Object.assign(f.browser, {
    verificationChallenge: async () => ({ id: challengeId }),
    continueVerification: async (_request: unknown, _signal: unknown, beforeClick: () => void) => {
      beforeClick();
      f.browser.evidence = [{ kind: 'CONFIRMATION_PAGE', pageUrl: input.binding.pageUrl, observedAt: new Date().toISOString(), text: 'Thank you for applying' }];
    },
  });
  await f.run('submit_application_form', input);
  const m = model(), ns = new NotificationService(f.service);
  const app = createApp({ service: f.service, scheduler: new Scheduler(new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {}), f.service, source, 'fixture', ns),
    events: new AgentEvents(), model: m, notifications: ns, origins: [], rootToken: 'test', backup: async () => 'fixture' });
  const route = `/api/v1/tasks/${f.task.id}/verification`;
  const body = JSON.stringify({ challengeId, operationId: randomUUID(), code: 'A1B2C3D4' });
  expect((await app.request(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status).toBe(401);
  expect((await app.request(`/api/v1/tasks/${f.task.id}/verify-browser-submission`, { method: 'POST', body: '{}' })).status).toBe(401);
  const token = (await (await app.request('/api/v1/devices/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).data.token;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const operations = f.store.db.prepare('SELECT count(*) AS n FROM operations').get()!.n;
  const response = await app.request(route, { method: 'POST', headers, body });
  expect(response.headers.get('cache-control')).toBe('no-store');
  const result = await response.json();
  expect(result.data.status).toBe('SUCCEEDED');
  expect(JSON.stringify(result)).not.toContain('A1B2C3D4');
  const replay = await app.request(route, { method: 'POST', headers, body });
  expect((await replay.json()).data.status).toBe('SUCCEEDED');
  expect(f.store.list('application')).toHaveLength(1);
  expect(f.store.db.prepare('SELECT count(*) AS n FROM operations').get()!.n).toBe(operations);
  expect(JSON.stringify(f.store.db.prepare('SELECT * FROM operations').all()) + JSON.stringify(f.store.db.prepare('SELECT data FROM events').all())).not.toContain('A1B2C3D4');
});
it('SDK sends the secret only to the dedicated route and performs no automatic retries', async () => {
  const calls: Array<{ path: string; body: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
    calls.push({ path: String(path), body: JSON.parse(options?.body as string) });
    return new Response(JSON.stringify({ ok: false, error: { code: 'VERIFICATION_CODE_INVALID', message: '验证码格式错误' } }), { headers: { 'Content-Type': 'application/json' }, status: 409 });
  });
  const client = new PaochiClient('http://localhost:4317', 'token'), taskId = randomUUID();
  await expect(client.verification(taskId, randomUUID(), 'A1B2C3D4')).rejects.toMatchObject({ code: 'VERIFICATION_CODE_INVALID' });
  expect(calls).toHaveLength(1);
  expect(calls[0].path).toBe(`http://localhost:4317/api/v1/tasks/${taskId}/verification`);
  expect(calls[0].body).not.toHaveProperty('input');
});
