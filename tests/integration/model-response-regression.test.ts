import { afterEach, expect, it, vi } from 'vitest';
import { TanStackModel } from '../../packages/infrastructure/src/model/tanstack.js';
import type { ModelInput } from '../../packages/application/src/ports/model.js';

afterEach(() => vi.restoreAllMocks());
const input = (): ModelInput => ({ system: 'fixture', messages: [{ role: 'user', content: 'fixture' }],
  runId: crypto.randomUUID(), sessionId: crypto.randomUUID(), signal: new AbortController().signal,
  tools: [{ name: 'fixture_tool', description: 'fixture', parameters: { type: 'object', properties: {} } }], onEvent: () => {} });
function response(argumentsText?: string, reason: string | null = 'stop', done = true) {
  const chunks = [
    { choices: [{ index: 0, delta: argumentsText === undefined ? { content: 'fixture text' } : {
      tool_calls: [{ index: 0, id: 'fixture-call', type: 'function', function: { name: 'fixture_tool', arguments: argumentsText } }],
    }, finish_reason: null }] },
    ...(reason ? [{ choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { prompt_tokens: 31, completion_tokens: 17, total_tokens: 48 } }] : []),
  ];
  return new Response(chunks.map(c => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', ...c })}\n\n`).join('') +
    (done ? 'data: [DONE]\n\n' : ''), { headers: { 'Content-Type': 'text/event-stream' } });
}
const model = () => new TanStackModel({ key: 'fixture-key', model: 'fixture', baseUrl: 'https://fixture.invalid/v1' });

it('uses 8192 by default and sends 16384 only when requested', async () => {
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());
  await model().complete(input());
  await model().complete({ ...input(), maxOutputTokens: 16384 });
  const bodies = network.mock.calls.map(c => JSON.parse(String(c[1]?.body)));
  expect(bodies.map(b => b.max_completion_tokens)).toEqual([8192, 16384]);
});
it('preserves malformed tool arguments, finish reason and actual usage for outer-loop diagnostics', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response('{"broken":"unfinished', 'tool_calls'));
  const result = await model().complete(input());
  expect(result.message.tool_calls?.[0].function.arguments).toBe('{"broken":"unfinished');
  expect(result.finishReason).toBe('tool_calls');
  expect(result.streamCompleted).toBe(true);
  expect(result).toMatchObject({ inputTokens: 31, outputTokens: 17 });
});
it('retains length termination instead of treating a truncated call as successful', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response('{"broken":', 'length'));
  const result = await model().complete(input());
  expect(result.finishReason).toBe('length');
  expect(result.message.tool_calls?.[0].function.arguments).toBe('{"broken":');
});
it.each([[null, false], ['stop', false], [null, true]] as const)('detects incomplete streams with reason=%s and done=%s', async (reason, done) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response(undefined, reason, done));
  const result = await model().complete(input());
  expect(result.streamCompleted).toBe(false);
  expect(result.message.content).toBe('fixture text');
});
it('reports transport failure separately from malformed tool JSON', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('fixture network disconnected'));
  await expect(model().complete(input())).rejects.toMatchObject({ code: 'MODEL_NETWORK_FAILED' });
});
