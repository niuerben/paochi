import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SearchAgent } from '../src/runtime.js';
import type { Checkpoint, JobBatch, JobBatchStorePort, ModelMessage, Run, RuntimeStorePort, Task, ToolExecution } from '@paochi/contracts';

const meta = () => ({ id: randomUUID(), version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
function fixture() {
  const task: Task = { ...meta(), sessionId: randomUUID(), type: 'SEARCH_JOB', subject: { kind: 'conversation', id: randomUUID(), version: 0 },
    reason: '整页实习岗位', payload: { outputDir: 'data/tmp/collection', targetCompanyCount: 1 }, dedupeKey: randomUUID(), status: 'RUNNING', generation: 1, attempts: 1 };
  const run: Run = { ...meta(), taskId: task.id, sessionId: task.sessionId, generation: 1, modelCalls: 0, toolCalls: 0 };
  task.lastRunId = run.id;
  let checkpoint: Checkpoint = { ...meta(), taskId: task.id, runId: run.id, messages: [], context: '{}', profileVersion: 0,
    phase: 'MODEL', modelCalls: 0, toolCalls: 0, pendingCalls: [] };
  const batches = new Map<string, JobBatch>();
  const receipts = new Map<string, ToolExecution>();
  const store: RuntimeStorePort & JobBatchStorePort = {
    createTask: async (input) => ({ ...task, ...input }), claimNextTask: async () => ({ task, run }), getQueueDepth: async () => 0, claimTask: async () => ({ task, run }), renewLease: async () => {}, getTask: async () => task, getRun: async () => run,
    getLatestRun: async () => run, getLatestCheckpoint: async () => checkpoint,
    saveCheckpoint: async (value) => { checkpoint = structuredClone(value); },
    saveToolExecution: async (value) => { receipts.set(value.callId, structuredClone(value)); },
    getToolExecution: async (_task, call) => receipts.get(call),
    commitTask: async (_task, _run, status, options) => {
      task.status = status; 
      Object.assign(run, options?.runUpdates); if (options?.checkpoint) checkpoint = structuredClone(options.checkpoint);
    },
    saveJobBatch: async (batch) => { batches.set(batch.id, batch); },
    getJobBatch: async (taskId, ref) => { const b = batches.get(ref); return b?.taskId === taskId ? b : undefined; },
    getJobBatches: async (taskId, company) => [...batches.values()].filter(b => b.taskId === taskId && b.company === company),
    getJobExport: async () => undefined, saveJobExport: async () => {},
  };
  const batch: JobBatch = { ...meta(), taskId: task.id, sourceUrl: 'https://example.com/jobs', company: 'Example',
    matchedCount: 30, rejectedCount: 0, errors: [], jobs: Array.from({ length: 30 }, (_, n) => ({
      platformJobId: String(n), title: `实习岗位${n}`, company: 'Example', url: `https://example.com/jobs/${n}`, rawSnippet: '实习'.repeat(500),
    })) };
  batches.set(batch.id, batch);
  return { task, run, store, batch, batches, receipts, checkpoint: () => checkpoint };
}
class InspectableSearch extends SearchAgent {
  complete(task: Task, cp: Checkpoint) { return this.isTaskComplete(task, cp); }
}
function extractionMessage(ref: string): ModelMessage[] {
  return [
    { role: 'assistant', content: null, tool_calls: [{ id: 'extract', type: 'function', function: { name: 'getJobPage', arguments: '{"action":"EXTRACT"}' } }] },
    { role: 'tool', tool_call_id: 'extract', content: JSON.stringify({ status: 'SUCCESS', pageRef: 'page', snapshotRef: 'snapshot',
      url: 'https://example.com/jobs', title: 'Example 实习', text: '提取成功', elements: [], truncated: false,
      batch: { batchRef: ref, count: 30, matchedCount: 30, rejectedCount: 0, preview: [], errors: [] } }) },
  ];
}
describe('整页批次交付', () => {
  it('模型可重试错误耗尽重试后提交断点并释放任务，而非遗留 RUNNING', async () => {
    const f = fixture();
    let attempts = 0;
    const agent = new SearchAgent({ store: f.store, jobBatchStore: f.store,
      model: { callModel: async () => { attempts++; throw Object.assign(new Error('provider timeout'), { retryable: true }); } } });
    const result = await agent.run(f.run.id);
    expect(attempts).toBe(3);
    expect(result.status).toBe('INTERRUPTED');
    expect(result.run.error).toBe('MODEL_RETRY_EXHAUSTED');
    expect(f.task.status).toBe('QUEUED');
    expect(f.checkpoint().modelCalls).toBe(3);
  });
  it('模型预算用尽仍将已提取整页排入导出，不再调用模型', async () => {
    const f = fixture(); f.checkpoint().messages.push(...extractionMessage(f.batch.id));
    f.run.modelCalls = 1; f.checkpoint().modelCalls = 1;
    const executed: unknown[] = [];
    const agent = new SearchAgent({ store: f.store, jobBatchStore: f.store, runtimePolicy: { maxModelCalls: 1 },
      model: { callModel: async () => { throw new Error('must not call model'); } },
      tools: { getDefinitions: () => [], registryTool: () => {}, execute: async call => {
        executed.push(call.input);
        return { status: 'SUCCESS', filePath: 'data/tmp/collection/Example.csv', fileName: 'Example.csv', format: 'csv', count: 30,
          addedCount: 30, company: 'Example', batchRefs: [f.batch.id], collectionStatus: 'PARTIAL' };
      } } });
    const result = await agent.run(f.run.id);
    expect(executed).toHaveLength(1);
    expect(executed[0]).toMatchObject({ batchRefs: [f.batch.id], format: 'csv' });
    expect(result.status).toBe('INTERRUPTED');
    expect(result.run.error).toBe('MODEL_BUDGET');
  });

  it('工具预算已满仍持久化待导出引用，供下一轮恢复', async () => {
    const f = fixture(); f.checkpoint().messages.push(...extractionMessage(f.batch.id));
    f.run.toolCalls = 1; f.checkpoint().toolCalls = 1;
    const agent = new SearchAgent({ store: f.store, jobBatchStore: f.store, runtimePolicy: { maxToolCalls: 1 },
      model: { callModel: async () => { throw new Error('must preserve export first'); } } });
    const result = await agent.run(f.run.id);
    expect(result.run.error).toBe('TOOL_BUDGET');
    expect(result.checkpoint?.pendingCalls[0]).toMatchObject({ name: 'exportJobs', input: { batchRefs: [f.batch.id] } });
  });

  it('部分交付不提前完成；只有同任务真实批次完整交付才能完成', async () => {
    const f = fixture(); const callId = 'export';
    f.checkpoint().messages.push({ role: 'assistant', content: null, tool_calls: [{ id: callId, type: 'function',
      function: { name: 'exportJobs', arguments: JSON.stringify({ batchRefs: [f.batch.id], format: 'csv', collectionStatus: 'COMPLETE' }) } }] });
    const receipt: ToolExecution = { ...meta(), taskId: f.task.id, callId, name: 'exportJobs', inputHash: 'test', result: {
      status: 'SUCCESS', filePath: 'Example.csv', fileName: 'Example.csv', format: 'csv', count: 30, company: 'Example',
      batchRefs: [f.batch.id], collectionStatus: 'PARTIAL',
    } };
    f.receipts.set(callId, receipt);
    const agent = new InspectableSearch({ store: f.store, jobBatchStore: f.store, model: { callModel: async () => ({}) } });
    expect(await agent.complete(f.task, f.checkpoint())).toBe(false);
    (receipt.result as Record<string, unknown>).collectionStatus = 'COMPLETE';
    expect(await agent.complete(f.task, f.checkpoint())).toBe(true);
    f.batch.taskId = randomUUID();
    expect(await agent.complete(f.task, f.checkpoint())).toBe(false);
  });

  it('模型视图保留待续采来源及批次引用，不重传完整岗位正文', async () => {
    const f = fixture();
    f.task.payload = { targetCompanyCount: 2 }; // 未指定路径，交由模型安排导出。
    f.checkpoint().messages.push(...extractionMessage(f.batch.id));
    const requests: unknown[][] = [];
    const agent = new SearchAgent({ store: f.store, jobBatchStore: f.store, runtimePolicy: { maxModelCalls: 1 },
      model: { callModel: async ({ messages }) => { requests.push(messages); return {}; } } });
    await agent.run(f.run.id);
    const view = JSON.stringify(requests[0]);
    expect(view).toContain(f.batch.id);
    expect(view).toContain('https://example.com/jobs');
    expect(view).not.toContain(f.batch.jobs[0].rawSnippet);
    expect(view.length).toBeLessThan(12000);
  });
});
