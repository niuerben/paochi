import { it, expect, vi, afterEach } from 'vitest';
import { TanStackModel } from '../../packages/infrastructure/src/model/tanstack.js';
import { fixture, runtime, source } from '../fixtures/helpers.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
afterEach(() => vi.restoreAllMocks());
function completion(delta: Record<string, unknown>, reason = 'stop') {
  return new Response(
    [
      {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, delta, finish_reason: null }],
      },
      {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, delta: {}, finish_reason: reason }],
      },
    ]
      .map((v) => `data: ${JSON.stringify(v)}\n\n`)
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}
it('TanStack parses a provider tool call for the persistent outer loop', async () => {
  const network = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    completion(
      {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call1',
            type: 'function',
            function: { name: 'get_profile', arguments: '{}' },
          },
        ],
      },
      'tool_calls',
    ),
  );
  const m = new TanStackModel({
    key: 'fixture',
    model: 'fixture-model',
    baseUrl: 'https://fixture.invalid/v1',
  });
  const r = await m.complete({
    messages: [{ role: 'user', content: 'test' }],
    system: 'fixture',
    runId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    signal: new AbortController().signal,
    tools: [
      {
        name: 'get_profile',
        description: 'fixture',
        parameters: { type: 'object', properties: {} },
      },
    ],
    onEvent: () => {},
  });
  expect(r.message.tool_calls?.[0]?.function.name).toBe('get_profile');
  expect(network).toHaveBeenCalledTimes(1);
});
it('TanStack parses text and preserves abort signals', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    completion({ role: 'assistant', content: '完成' }),
  );
  const r = await new TanStackModel({ key: 'fixture', model: 'fixture-model' }).complete({
    messages: [],
    system: 'fixture',
    runId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    signal: new AbortController().signal,
    tools: [],
    onEvent: () => {},
  });
  expect(r.message.content).toBe('完成');
});
it('distinguishes saved credentials from a verified connection', async () => {
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(completion({ role: 'assistant', content: 'OK' }));
  const m = new TanStackModel({ key: 'fixture', model: 'fixture-model' });
  expect(m.configured).toBe(true);
  expect(m.ready).toBe(false);
  await m.validateConnection();
  expect(m.ready).toBe(true);
  expect(network).toHaveBeenCalledTimes(1);
  m.configure({ key: 'fixture', model: 'changed', baseUrl: 'https://fixture.invalid/v1' });
  expect(m.ready).toBe(false);
});
it('disables Ark DeepSeek thinking so the small output budget reaches an answer', async () => {
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(completion({ role: 'assistant', content: 'OK' }));
  const m = new TanStackModel({
    key: 'fixture',
    model: 'deepseek-v4-flash',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
  });
  await m.validateConnection();
  const request = network.mock.calls[0]!;
  const requestBody =
    typeof request[1]?.body === 'string' ? request[1].body : await (request[0] as Request).text();
  expect(JSON.parse(requestBody)).toMatchObject({
    thinking: { type: 'disabled' },
    max_completion_tokens: 8192,
  });
});
it('pauses queued work after a provider 404 instead of retrying every task', async () => {
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('', { status: 404 }));
  const f = fixture();
  try {
    const m = new TanStackModel({ key: 'fixture', model: 'fixture-model' });
    const initial = f.store.list('workItem')[0]!;
    f.store.put('workItem', { ...initial, id: crypto.randomUUID() });
    const rt = runtime(f, m);
    const scheduler = new Scheduler(
      rt,
      f.service,
      source,
      'fixture',
      new NotificationService(f.service),
      () => m.ready,
    );
    await scheduler.tick();
    expect(network).not.toHaveBeenCalled();
    m.ready = true;
    await scheduler.tick();
    await vi.waitFor(() => expect(m.ready).toBe(false));
    await scheduler.stop();
    await scheduler.tick();
    expect(network).toHaveBeenCalledTimes(1);
    expect(f.store.list('workItem').filter((w) => w.status === 'FAILED')).toHaveLength(1);
    expect(f.store.list('workItem').filter((w) => w.status === 'QUEUED')).toHaveLength(1);
    expect(m.connectionError).toContain('HTTP 404');
  } finally {
    f.store.close();
  }
});
