import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jobSchema } from '@paochi/contracts';
import { SqliteStore } from '../../infrastructure/src/store.js';
import { MainAgent, RecommendAgent } from '../src/runtime.js';

const stores: SqliteStore[] = [];
afterEach(() => { stores.forEach(store => store.close()); stores.length = 0; });
async function fixture() {
  const store = new SqliteStore(':memory:'); stores.push(store);
  const job = jobSchema.parse({ id: randomUUID(), version: 1, createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(), title: '前端工程师', company: '测试', text: 'React 前端开发', contentHash: randomUUID() });
  await store.upsertJob(job);
  const task = await store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: 'React 前端', payload: { jobIds: [job.id] } });
  return { store, job, task };
}
describe('recommendation quality gate', () => {
  it('uses model scores, requires ranking before pushing, and records the originating task', async () => {
    const { store, task, job } = await fixture();
    const item = { jobId: job.id, score: 92, reason: 'React 技术栈匹配' };
    const model = { callModel: vi.fn().mockResolvedValueOnce({ text: JSON.stringify({ items: [{ ...item, flags: [] }], total: 1 }) })
      .mockResolvedValue({ tool_calls: [{ id: 'push', name: 'push_jobs', arguments: JSON.stringify({ recommendations: [item] }) }] }) };
    const result = await new RecommendAgent({ store, model }).run(task.id);
    expect(result.status).toBe('SUCCEEDED');
    expect(await store.listRecommendations()).toMatchObject([{ score: 92, taskId: task.id }]);
    expect(result.run.modelCalls).toBe(2);
  });
  it('terminates after three invalid rankings across resumed runs without pushing', async () => {
    const { store, task } = await fixture();
    const model = { callModel: vi.fn().mockResolvedValue({ text: '{invalid' }) };
    for (let i = 0; i < 3; i++) {
      await new RecommendAgent({ store, model, runtimePolicy: { maxModelCalls: 1 } }).run(task.id);
      if ((await store.getTask(task.id))?.status === 'FAILED') break;
    }
    expect((await store.getTask(task.id))?.status).toBe('FAILED');
    expect(model.callModel).toHaveBeenCalledTimes(3);
    expect(await store.listRecommendations()).toEqual([]);
  });
  it('rejects a push of jobs outside the latest successful ranking', async () => {
    const { store, task, job } = await fixture();
    const fakeId = randomUUID();
    const model = { callModel: vi.fn().mockResolvedValueOnce({ text: JSON.stringify({ items: [{ jobId: job.id, score: 90, reason: 'React', flags: [] }], total: 1 }) })
      .mockResolvedValue({ tool_calls: [{ id: 'bad-push', name: 'push_jobs', arguments: JSON.stringify({ recommendations: [{ jobId: fakeId, score: 100, reason: 'invented' }] }) }] }) };
    await new RecommendAgent({ store, model }).run(task.id);
    expect(await store.listRecommendations()).toEqual([]);
  });
  it('limits supplied tools to the agent whitelist', async () => {
    const { store } = await fixture();
    const task = await store.createTask({ sessionId: randomUUID(), type: 'MAIN', reason: 'test' });
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const agent = new MainAgent({ store, runtimePolicy: { maxModelCalls: 1 },
      tools: { getDefinitions: () => [], registryTool: () => {}, execute },
      model: { callModel: async () => ({ tool_calls: [{ id: 'unauthorized', name: 'push_jobs', arguments: '{}' }] }) } });
    await agent.run(task.id).catch(() => undefined);
    expect(execute).not.toHaveBeenCalled();
  });
  it('allows a valid third attempt after two rejected rankings', async () => {
    const { store, task, job } = await fixture();
    const item = { jobId: job.id, score: 88, reason: 'React 岗位证据匹配' };
    const model = { callModel: vi.fn().mockResolvedValueOnce({ text: 'invalid' }).mockResolvedValueOnce({ text: 'invalid' })
      .mockResolvedValueOnce({ text: JSON.stringify({ items: [{ ...item, flags: [] }], total: 1 }) })
      .mockResolvedValue({ tool_calls: [{ id: 'push-third', name: 'push_jobs', arguments: JSON.stringify({ recommendations: [item] }) }] }) };
    expect((await new RecommendAgent({ store, model }).run(task.id)).status).toBe('SUCCEEDED');
    expect(await store.listRecommendations()).toHaveLength(1);
  });
  it('does not push in the same model turn that requested a new ranking', async () => {
    const { store, task, job } = await fixture();
    const item = { jobId: job.id, score: 88, reason: 'React' };
    const rank = { text: JSON.stringify({ items: [{ ...item, flags: [] }], total: 1 }) };
    const model = { callModel: vi.fn().mockResolvedValueOnce(rank).mockResolvedValueOnce({ tool_calls: [
      { id: 'rerank-again', name: 'rerank_jobs', arguments: JSON.stringify({ jobIds: [job.id] }) },
      { id: 'premature-push', name: 'push_jobs', arguments: JSON.stringify({ recommendations: [item] }) },
    ] }).mockResolvedValueOnce(rank) };
    await new RecommendAgent({ store, model, runtimePolicy: { maxModelCalls: 3 } }).run(task.id);
    expect(await store.listRecommendations()).toEqual([]);
  });
  it('stops before a fourth ranking when the model rejects three valid-shaped results', async () => {
    const { store, task, job } = await fixture();
    let calls = 0;
    const model = { callModel: vi.fn(async () => ++calls % 2
      ? { text: JSON.stringify({ items: [{ jobId: job.id, score: 80, reason: 'React', flags: [] }], total: 1 }) }
      : { tool_calls: [{ id: `reject-${calls}`, name: 'rerank_jobs', arguments: JSON.stringify({ jobIds: [job.id] }) }] }) };
    for (let i = 0; i < 2; i++) await new RecommendAgent({ store, model }).run(task.id);
    expect((await store.getTask(task.id))?.status).toBe('FAILED');
    expect(model.callModel).toHaveBeenCalledTimes(6);
    expect(await store.listRecommendations()).toEqual([]);
  });
});
