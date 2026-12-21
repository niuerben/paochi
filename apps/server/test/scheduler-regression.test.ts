import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { BackgroundScheduler } from '../src/scheduler.js';

const stores: SqliteStore[] = [];
afterEach(() => { stores.forEach(store => store.close()); stores.length = 0; vi.useRealTimers(); });
describe('scheduler production contracts', () => {
  it('makes successfully exported search jobs available to the cascaded recommendation', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'paochi-search-chain-'));
    const store = new SqliteStore(':memory:'); stores.push(store);
    try {
      const searchTask = await store.createTask({ sessionId: randomUUID(), type: 'SEARCH_JOB', reason: 'React 开发岗位', payload: { company: '测试' } });
      const reviewed: string[][] = [];
      const model = { callModel: async (params: { messages: unknown[]; tools?: unknown[] }) => {
        const tools = JSON.stringify(params.tools ?? []);
        if (tools.includes('exportJobs')) {
          const batchId = randomUUID();
          const now = new Date().toISOString();
          await store.saveJobBatch({ id: batchId, version: 1, createdAt: now, updatedAt: now,
            taskId: searchTask.id, sourceUrl: 'https://example.com/jobs', company: '测试',
            matchedCount: 1, rejectedCount: 0, errors: [],
            jobs: [{ title: 'React 工程师', company: '测试', platformJobId: 'react-1', url: 'https://example.com/jobs/1', rawSnippet: 'React 开发经验' }],
          });
          return { tool_calls: [{ id: 'export', name: 'exportJobs', arguments: JSON.stringify({
            format: 'csv', outputPath: join(directory, 'jobs.csv'), batchRefs: [batchId], collectionStatus: 'COMPLETE',
          }) }] };
        }
        const { content } = params.messages.at(-1) as { content: string };
        const { jobs } = JSON.parse(content.split('\n').at(-1)!) as { jobs: { id: string }[] };
        reviewed.push(jobs.map(job => job.id));
        return { text: JSON.stringify({ target_jobs: [
          { id: jobs[0].id, score: 91, reason: 'React 开发经验匹配', risks: [] },
        ] }) };
      } };
      const scheduler = new BackgroundScheduler({ store, model });
      await scheduler.step();
      const jobs = await store.recallJobs({ company: '测试', status: 'OPEN', limit: 100, offset: 0 });
      expect(jobs).toHaveLength(1);
      expect(await store.listRecommendations()).toEqual([]);
      const followup = await scheduler.step();
      expect(followup).toMatchObject({ type: 'RECOMMEND_JOB', status: 'SUCCEEDED' });
      expect(reviewed).toEqual([[jobs[0].id]]);
      expect(await store.listRecommendations()).toMatchObject([
        { jobId: jobs[0].id, taskId: followup!.id, score: 91, reason: 'React 开发经验匹配' },
      ]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it('passes a claimed run ID and commits search success with its followup atomically', async () => {
    const store = new SqliteStore(':memory:'); stores.push(store);
    const task = await store.createTask({ sessionId: randomUUID(), type: 'SEARCH_JOB', reason: 'search', payload: { company: '测试' } });
    const scheduler = new BackgroundScheduler({ store, model: { callModel: async () => ({}) },
      createSearchAgent: deps => ({ run: async (runId: string) => {
        const run = await deps.store.getRun(runId);
        expect(run?.taskId).toBe(task.id);
        await deps.store.commitTask(task.id, runId, 'SUCCEEDED');
        // The followup must already exist when the commit returns, before run() returns.
        expect(await store.getQueueDepth(['RECOMMEND_JOB'])).toBe(1);
        return { status: 'SUCCEEDED', run: run! };
      } } as never) });
    await scheduler.step();
    expect(await store.getQueueDepth(['RECOMMEND_JOB'])).toBe(1);
  });
  it('does not count a running task as idle time', async () => {
    vi.useFakeTimers(); const store = new SqliteStore(':memory:'); stores.push(store);
    const task = await store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: 'recommend' });
    const generateDefaultSearchTask = vi.fn();
    const scheduler = new BackgroundScheduler({ store, model: { callModel: async () => ({}) },
      generator: { generateDefaultSearchTask } as never,
      createRecommendAgent: deps => ({ run: async () => {
        await vi.advanceTimersByTimeAsync(65_000);
        const run = await store.getLatestRun(task.id);
        await deps.store.commitTask(task.id, run!.id, 'SUCCEEDED');
      } } as never) });
    await scheduler.step(); await scheduler.step();
    expect(generateDefaultSearchTask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(59_999); await scheduler.step();
    expect(generateDefaultSearchTask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); await scheduler.step();
    expect(generateDefaultSearchTask).toHaveBeenCalledTimes(1);
  });
});
