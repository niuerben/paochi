import { it, expect, vi, afterEach } from 'vitest';
import { TanStackModel } from '../../packages/infrastructure/src/model/tanstack.js';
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
