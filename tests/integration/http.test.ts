import { it, expect, afterEach } from 'vitest';
import { fixture, source, model, command, runtime } from '../fixtures/helpers.js';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { DomainError } from '../../packages/domain/src/common.js';
const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));
function setup(configureModel?: Parameters<typeof createApp>[0]['configureModel']) {
  const f = fixture();
  stores.push(f.store);
  const m = model(),
    ns = new NotificationService(f.service);
  const scheduler = new Scheduler(runtime(f, m), f.service, source, 'fixture', ns);
  const app = createApp({
    service: f.service,
    scheduler,
    events: new AgentEvents(),
    model: m,
    notifications: ns,
    rootToken: 'fixture',
    origins: ['http://localhost:4317'],
    backup: async () => '/fixture',
    remoteAddress: () => '127.0.0.1',
    configureModel:
      configureModel ??
      (() => {
        m.configured = true;
      }),
  });
  return { f, app, m };
}
it('requires pairing, validates origin and shares state through the public API', async () => {
  const { app } = setup();
  expect((await app.request('/api/v1/system/state')).status).toBe(401);
  const b = await app.request('/api/v1/devices/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'WEB' }),
  });
  const data = await b.json();
  const headers = {
    Authorization: `Bearer ${data.data.token}`,
    'Content-Type': 'application/json',
  };
  const r = await app.request('/api/v1/system/state', { headers });
  expect(r.status).toBe(200);
  expect((await r.json()).data.jobs).toHaveLength(1);
  expect(
    (
      await app.request('/api/v1/system/state', {
        headers: { ...headers, Origin: 'https://untrusted.invalid' },
      })
    ).status,
  ).toBe(403);
});
it('saves validated model settings without returning the key', async () => {
  const { app, m } = setup();
  m.configured = false;
  const bootstrap = await app.request('/api/v1/devices/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const token = (await bootstrap.json()).data.token;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const response = await app.request('/api/v1/system/model', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      key: 'fixture-only',
      model: 'fixture-model',
      baseUrl: 'https://fixture.invalid/v1',
    }),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain('fixture-only');
  expect(m.configured).toBe(true);
  expect(
    (
      await app.request('/api/v1/system/model', {
        method: 'POST',
        headers,
        body: JSON.stringify({ key: 'fixture', model: 'fixture', baseUrl: 'file:///private' }),
      })
    ).status,
  ).toBe(400);
});
it('awaits connection validation and rejects invalid model settings', async () => {
  let rejectValidation!: (error: Error) => void;
  const validation = new Promise<void>((_resolve, reject) => {
    rejectValidation = reject;
  });
  const { app, m } = setup(() => validation);
  m.configured = false;
  const bootstrap = await app.request('/api/v1/devices/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const token = (await bootstrap.json()).data.token;
  let finished = false;
  const pending = Promise.resolve(
    app.request('/api/v1/system/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        key: 'fixture-only',
        model: 'fixture',
        baseUrl: 'https://fixture.invalid/v1',
      }),
    }),
  ).then((response) => {
    finished = true;
    return response;
  });
  await new Promise((done) => setImmediate(done));
  expect(finished).toBe(false);
  rejectValidation(new DomainError('MODEL_CONNECTION_FAILED', '模型接口返回 HTTP 404', 502));
  const response = await pending;
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain('fixture-only');
  expect(m.configured).toBe(false);
});
it('revoked devices lose access', async () => {
  const { app } = setup();
  const b = await app.request('/api/v1/devices/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const d = (await b.json()).data;
  const headers = { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' };
  await app.request(`/api/v1/devices/${d.deviceId}/revoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify(command()),
  });
  expect((await app.request('/api/v1/system/state', { headers })).status).toBe(401);
});
