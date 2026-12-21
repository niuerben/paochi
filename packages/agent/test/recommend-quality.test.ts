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
  it('persists the selected score and reason without a second model call or risk penalty', async () => {
    const { store, task, job } = await fixture();
    const item = { id: job.id, score: 92, reason: 'React 技术栈匹配', risks: ['团队方向待核实'] };
    const callModel = vi.fn().mockResolvedValue({ text: JSON.stringify({ target_jobs: [item] }) });
    const result = await new RecommendAgent({ store, model: { callModel } }).run(task.id);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.run.modelCalls).toBe(1);
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(await store.listRecommendations()).toMatchObject([
      { jobId: job.id, score: 92, reason: item.reason, taskId: task.id, status: 'PENDING' },
    ]);
  });

  it('drops invented IDs and keeps the strongest selection per real ID', async () => {
    const { store, task, job } = await fixture();
    const item = { id: job.id, score: 65, reason: '初选', risks: [] };
    const target_jobs = [item, { ...item, id: randomUUID(), score: 100 },
      { ...item, score: 89.6, reason: 'React 开发经历匹配' }];
    const model = { callModel: async () => ({ text: JSON.stringify({ target_jobs }) }) };
    const result = await new RecommendAgent({ store, model }).run(task.id);
    expect(result.status).toBe('SUCCEEDED');
    expect(await store.listRecommendations()).toMatchObject([
      { jobId: job.id, score: 90, reason: 'React 开发经历匹配' },
    ]);
  });

  it('ignores a model tool call attempting to push without a validated selection', async () => {
    const { store, task, job } = await fixture();
    const callModel = vi.fn().mockResolvedValue({ tool_calls: [{
      id: 'premature', name: 'push_jobs', arguments: JSON.stringify({
        recommendations: [{ jobId: job.id, score: 100, reason: '绕过选择' }],
      }),
    }] });
    const result = await new RecommendAgent({ store, model: { callModel } }).run(task.id);
    expect(result.status).toBe('SUCCEEDED');
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(await store.listRecommendations()).toEqual([]);
  });

  it.each(['empty', 'invalid JSON', 'invalid schema', 'offline'])('%s respects the fallback boundary', async mode => {
    const { store, task, job } = await fixture();
    const meta = { id: randomUUID(), version: 1, createdAt: job.createdAt, updatedAt: job.updatedAt };
    await store.saveResume({ ...meta, isActive: true, content: '2027届本科在读，Python / RAG / MCP / LangGraph / Tool Call' });
    await store.savePreference({ ...meta, id: randomUUID(), promptText: 'Agent 开发实习生' });
    const match = jobSchema.parse({ ...job, id: randomUUID(), title: 'Agent 研发实习生',
      text: 'Agent 研发实习生 Python / RAG / MCP / LangGraph / Tool Call', contentHash: randomUUID() });
    await store.upsertJob(match);
    const callModel = vi.fn(async () => {
      if (mode === 'offline') throw new Error('offline');
      if (mode === 'invalid JSON') return { text: '{invalid' };
      if (mode === 'invalid schema') return { text: '{"target_jobs":"invalid"}' };
      return { text: '{"target_jobs":[]}' };
    });
    const result = await new RecommendAgent({ store, model: { callModel } }).run(task.id);
    expect(result.status).toBe('SUCCEEDED');
    expect(callModel).toHaveBeenCalledTimes(1);
    const saved = await store.listRecommendations();
    if (mode === 'empty') expect(saved).toEqual([]);
    else expect(saved).toMatchObject([{ jobId: match.id, reason: expect.stringMatching(/^规则兜底匹配/) }]);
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
});
