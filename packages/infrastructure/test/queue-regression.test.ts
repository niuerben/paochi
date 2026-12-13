import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteStore } from '../src/store.js';

const stores: SqliteStore[] = [];
const open = () => { const store = new SqliteStore(':memory:'); stores.push(store); return store; };
const input = () => ({ sessionId: randomUUID(), type: 'SEARCH_JOB' as const, reason: 'search', dedupeKey: randomUUID() });
afterEach(() => { stores.forEach(store => store.close()); stores.length = 0; vi.useRealTimers(); });

describe('persistent queue invariants', () => {
  it('deduplicates task creation within the same session and type', async () => {
    const store = open(); const task = input();
    const first = await store.createTask(task);
    expect((await store.createTask(task)).id).toBe(first.id);
    expect(await store.getQueueDepth(['SEARCH_JOB'])).toBe(1);
  });
  it('claims expired leases and fences the old run', async () => {
    vi.useFakeTimers(); const store = open();
    const task = await store.createTask(input());
    const old = await store.claimTask(task.id, 1000);
    await vi.advanceTimersByTimeAsync(1001);
    const next = await store.claimNextTask(['SEARCH_JOB'], 1000);
    expect(next?.task.id).toBe(task.id);
    expect(next?.run.generation).toBe(old.run.generation + 1);
    await expect(store.commitTask(task.id, old.run.id, 'SUCCEEDED')).rejects.toThrow();
  });
  it('claims FIFO, ignores unrelated types, and handles empty type lists', async () => {
    vi.useFakeTimers(); const store = open();
    const first = await store.createTask(input());
    await vi.advanceTimersByTimeAsync(1);
    await store.createTask(input());
    expect((await store.claimNextTask(['SEARCH_JOB'], 1000))?.task.id).toBe(first.id);
    expect(await store.claimNextTask([], 1000)).toBeUndefined();
    expect(await store.getQueueDepth(['MAIN'])).toBe(0);
  });
  it('validates an entire recommendation batch before writing anything', async () => {
    const store = open();
    await expect(store.saveRecommendations([{ id: randomUUID(), score: 101 } as never])).rejects.toThrow();
    expect(await store.listRecommendations()).toEqual([]);
  });
  it('rolls back search completion when its followup cannot be created', async () => {
    const store = open(); const task = await store.createTask(input());
    const { run } = await store.claimTask(task.id, 1000);
    await expect(store.commitTask(task.id, run.id, 'SUCCEEDED', { followupTask: {
      sessionId: task.sessionId, type: 'RECOMMEND_JOB', reason: undefined as never,
    } })).rejects.toThrow();
    expect((await store.getTask(task.id))?.status).toBe('RUNNING');
    expect((await store.getRun(run.id))?.finishedAt).toBeUndefined();
    expect(await store.getQueueDepth(['RECOMMEND_JOB'])).toBe(0);
  });
});
