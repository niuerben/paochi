import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../src/runtime.js';
import type { Task, Run, RuntimeStorePort, ModelPort } from '@paochi/contracts';

function fixture(callModel: ModelPort['callModel'], maxRunDurationMs = 1000) {
  const at = new Date().toISOString();
  const meta = () => ({ id: randomUUID(), version: 1, createdAt: at, updatedAt: at });
  const task: Task = { ...meta(), sessionId: randomUUID(), subject: { kind: 'conversation', id: randomUUID(), version: 0 },
    reason: 'test', payload: {}, dedupeKey: 'test', status: 'RUNNING', generation: 1, attempts: 1 };
  const run: Run = { ...meta(), taskId: task.id, sessionId: task.sessionId, generation: 1, status: 'RUNNING', modelCalls: 0, toolCalls: 0 };
  const store = { getRun: async () => run, getTask: async () => task, getLatestCheckpoint: async () => undefined,
    renewLease: vi.fn(async () => {}), saveCheckpoint: vi.fn(async () => {}), commitTask: vi.fn(async () => {}) };
  const agent = new AgentRuntime({ store: store as unknown as RuntimeStorePort, model: { callModel },
    runtimePolicy: { maxRunDurationMs, heartbeatIntervalMs: 100 } });
  return { agent, task, run, store };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe('Runtime 模型失败诊断与取消', () => {
  it('三次失败保留各次诊断和最后一次原因，不改变错误码', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let count = 0;
    const f = fixture(async () => { throw Object.assign(new Error('sensitive payload'), { retryable: true,
      diagnostic: { reason: 'IDLE_TIMEOUT', attempt: 1, receivedBytes: ++count, textCharacters: 0 } }); });
    const result = await f.agent.run(f.run.id);
    expect(result).toMatchObject({ status: 'INTERRUPTED', run: { error: 'MODEL_RETRY_EXHAUSTED', modelCalls: 3, toolCalls: 0 } });
    expect(log.mock.calls.filter(c => c[0] === '[ModelFailure]')).toHaveLength(3);
    expect(log.mock.calls.at(-1)?.[1]).toMatchObject({ taskId: f.task.id, runId: f.run.id, diagnostic: { receivedBytes: 3 } });
    expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive payload');
  });
  it.each(['deadline', 'lease', 'identity'] as const)('%s 退出会取消在途请求', async (mode) => {
    vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {});
    let signal: AbortSignal | undefined;
    const f = fixture(async (params) => new Promise((_resolve, reject) => {
      signal = params.signal;
      signal?.addEventListener('abort', () => reject(signal!.reason), { once: true });
    }));
    const promise = f.agent.run(f.run.id).catch(e => e);
    await vi.advanceTimersByTimeAsync(1);
    if (mode === 'lease') f.store.renewLease.mockRejectedValue(new Error('LEASE_REVOKED'));
    if (mode === 'identity') f.task.generation++;
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;
    if (mode === 'deadline') expect(result.run.error).toBe('RUN_TIMEOUT');
    else expect(result).toBeInstanceOf(Error);
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('所有 invokeModel 调用（含摘要）都会记录失败诊断', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = Object.assign(new Error('private text'), { retryable: true, diagnostic: { reason: 'FIRST_BYTE_TIMEOUT' } });
    const f = fixture(async () => { throw failure; });
    const invoke = f.agent as unknown as { invokeModel: (run: Run, deadline: number, params: Parameters<ModelPort['callModel']>[0]) => Promise<unknown> };
    await expect(invoke.invokeModel(f.run, Date.now() + 1000, { messages: [] })).rejects.toBe(failure);
    expect(log).toHaveBeenCalledWith('[ModelFailure]', expect.objectContaining({ diagnostic: { reason: 'FIRST_BYTE_TIMEOUT' } }));
  });

});
