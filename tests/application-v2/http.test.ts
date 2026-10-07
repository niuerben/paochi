import { afterEach, expect, it } from 'vitest';
import { setup, signal } from './helpers.js';
import { command, model, source } from '../fixtures/helpers.js';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { activatedStateSchema } from '../../packages/contracts/src/api/application-v2.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));
it('uses authenticated material/file routes and creates authorization through the existing response route', async () => {
  const f = setup();
  stores.push(f.store);
  const prepared = await f.ready();
  const m = model();
  const ns = new NotificationService(f.service);
  const runtime = new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {});
  const app = createApp({
    service: f.service,
    scheduler: new Scheduler(runtime, f.service, source, 'fixture', ns),
    events: new AgentEvents(),
    model: m,
    notifications: ns,
    origins: ['http://localhost:4317'],
    rootToken: 'v2-test',
    backup: async () => 'fixture',
  });
  const bootstrap = await app.request('/api/v1/devices/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const token = (await bootstrap.json()).data.token;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const state = await app.request('/api/v1/system/state', { headers });
  expect(
    activatedStateSchema.parse((await state.json()).data).applicationV2?.materials,
  ).toHaveLength(1);
  expect((await app.request(`/api/v1/files/${prepared.file.fileId}`)).status).toBe(401);
  const download = await app.request(`/api/v1/files/${prepared.file.fileId}`, { headers });
  expect(download.headers.get('content-type')).toContain('text/plain');
  expect(await download.text()).toBe('测试简历正文');
  expect((await app.request('/api/v1/files/../../app.sqlite', { headers })).status).toBe(404);
  const card = f.repo.list('card')[0];
  const rejected = await app.request(`/api/v1/interactions/${card.id}/respond`, {
    method: 'POST',
    headers,
    body: JSON.stringify(
      command({ optionId: 'authorize_submission', confirmed: false }, card.version),
    ),
  });
  expect(rejected.status).toBe(409);
  expect((await rejected.json()).error.code).toBe('CONFIRMATION_REQUIRED');
  const accepted = await app.request(`/api/v1/interactions/${card.id}/respond`, {
    method: 'POST',
    headers,
    body: JSON.stringify(
      command({ optionId: 'authorize_submission', confirmed: true }, card.version),
    ),
  });
  expect(accepted.status).toBe(200);
  expect((await accepted.json()).data).toMatchObject({
    reviewId: prepared.review.id,
    confirmed: true,
  });
  expect(f.browser.clicks).toBe(0);
});
it('replays export commands before checking later material versions', async () => {
  const f = setup();
  stores.push(f.store);
  await f.ready();
  const a = f.app.material(f.task.id)!;
  const c = command({ resumeVersion: a.resumeVersion, format: 'TXT' }, a.version);
  const first = await f.app.command('resume.export', a.id, c, signal());
  await f.app.command(
    'resume.edit',
    a.id,
    command({ resumeVersion: a.resumeVersion, resumeText: 'New resume only' }, a.version),
    signal(),
  );
  expect(await f.app.command('resume.export', a.id, c, signal())).toEqual(first);
  await expect(
    f.app.command(
      'resume.export',
      a.id,
      { ...c, input: { resumeVersion: a.resumeVersion, format: 'PDF' } },
      signal(),
    ),
  ).rejects.toMatchObject({ code: 'OPERATION_CONFLICT' });
});
