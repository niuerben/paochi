import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { taskSchema, toolSpecs, type Task } from '@paochi/contracts';
import { MainAgent } from '../../../packages/agent/src/runtime.js';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { BackgroundScheduler } from '../src/scheduler.js';

let dir: string;
let db: SqliteStore;
let a: SqliteStore;
const claim = (store = a) => store.claimNextTask(['SEARCH_JOB', 'RECOMMEND_JOB'], 30_000);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'paochi-priority-'));
  db = new SqliteStore(join(dir, 'test.sqlite'));
  a = db.forUser('alice');
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function cruise(type: 'SEARCH_JOB' | 'RECOMMEND_JOB' = 'SEARCH_JOB') {
  return a.createTask({ sessionId: randomUUID(), type, reason: '日常巡航', payload: { cruise: true } });
}

async function requestSearch(company: string, priority?: number) {
  const sessionId = randomUUID();
  const reason = '搜索' + company + 'Agent开发';
  const main = await a.createTask({ sessionId, type: 'MAIN', reason: 'USER_MESSAGE', payload: { text: reason } });
  const model = { callModel: vi.fn().mockResolvedValueOnce({
    tool_calls: [{ id: randomUUID(), name: 'create_task', arguments: JSON.stringify({
      type: 'SEARCH_JOB', reason, priority, payload: { company, outputDir: dir },
    }) }],
  }).mockResolvedValue({ text: '已安排搜索' }) };
  expect((await new MainAgent({ store: a, model }).run(main.id)).status).toBe('SUCCEEDED');
  const tasks = (await db.listTasksByUser('alice', 100)).filter(t => t.sessionId === sessionId && t.type === 'SEARCH_JOB');
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({ reason, priority: priority ?? 100, status: 'QUEUED' });
  return tasks[0];
}

function workerFor(task: Task) {
  const company = String(task.payload.company);
  return new BackgroundScheduler({ store: a, model: {
    async callModel({ tools, messages }) {
      if (tools) {
        const id = randomUUID();
        const now = new Date().toISOString();
        await a.saveJobBatch({ id, version: 1, createdAt: now, updatedAt: now, taskId: task.id,
          sourceUrl: 'https://example.com/jobs', company, matchedCount: 1, rejectedCount: 0, errors: [],
          jobs: [{ title: 'Agent开发', company, platformJobId: 'agent-1', url: 'https://example.com/jobs/1',
            rawSnippet: 'Python、RAG 和智能体开发' }] });
        return { tool_calls: [{ id: randomUUID(), name: 'exportJobs', arguments: JSON.stringify({
          format: 'csv', outputPath: join(dir, 'jobs.csv'), batchRefs: [id], collectionStatus: 'COMPLETE',
        }) }] };
      }
      const { content } = messages.at(-1) as { content: string };
      const { jobs } = JSON.parse(content.split('\n').at(-1)!);
      return { text: JSON.stringify({ target_jobs: [
        { id: jobs[0].id, score: 96, reason: '智能体开发匹配', risks: [] },
      ] }) };
    },
  } });
}

it('01 主助手插队不撤销当前租约，下一步越过普通推荐和搜索', async () => {
  const current = await cruise();
  const { run } = await a.claimTask(current.id, 30_000);
  const search = await cruise();
  const rec = await cruise('RECOMMEND_JOB');
  const urgent = await requestSearch('腾讯');
  expect(await a.getTask(current.id)).toMatchObject({ status: 'RUNNING', lastRunId: run.id, generation: run.generation });
  await a.commitTask(current.id, run.id, 'SUCCEEDED', { expectedGeneration: run.generation });
  expect(await workerFor(urgent).step()).toMatchObject({ id: urgent.id, priority: 100, status: 'SUCCEEDED' });
  for (const task of [rec, search]) expect(await a.getTask(task.id)).toMatchObject({ priority: 0, status: 'QUEUED' });
});

it('02 搜索级联继承高优先级，推荐先于普通搜索落库', async () => {
  const ordinary = await cruise();
  const urgent = await requestSearch('腾讯');
  const worker = workerFor(urgent);
  expect(await worker.step()).toMatchObject({ id: urgent.id, status: 'SUCCEEDED' });
  const next = await worker.step();
  expect(next).toMatchObject({ type: 'RECOMMEND_JOB', priority: 100, status: 'SUCCEEDED',
    payload: { sourceTaskId: urgent.id } });
  const jobs = await a.recallJobs({ company: '腾讯', status: 'OPEN', limit: 10, offset: 0 });
  expect(jobs).toHaveLength(1);
  expect(await a.listRecommendations()).toMatchObject([{ taskId: next!.id, jobId: jobs[0].id, score: 96 }]);
  expect((await a.getTask(ordinary.id))?.status).toBe('QUEUED');
});

it('03 同优先级先进先出，高优清空后恢复普通任务', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const t0 = await cruise();
  const t1 = await requestSearch('腾讯');
  const t2 = await requestSearch('小红书');
  for (const expected of [t1, t2, t0]) {
    const claimed = await claim();
    expect(claimed?.task.id).toBe(expected.id);
    await a.commitTask(expected.id, claimed!.run.id, 'SUCCEEDED');
  }
  expect(await claim()).toBeUndefined();
  const explicit = await requestSearch('腾讯', 0);
  const rec = await cruise('RECOMMEND_JOB');
  expect((await claim())?.task.id).toBe(rec.id);
  expect((await claim())?.task.id).toBe(explicit.id);
  const { priority, ...legacy } = t0;
  expect(priority).toBe(0);
  expect(taskSchema.parse(legacy).priority).toBe(0);
  expect(toolSpecs.create_task.input.safeParse({ type: 'SEARCH_JOB', reason: '搜索', priority: 1.5 }).success).toBe(false);
});

it('04 过期高优先接管，相同去重键和会话下的其他账号独立出队', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const b = db.forUser('bob');
  const shared = { sessionId: randomUUID(), type: 'SEARCH_JOB' as const, dedupeKey: 'same', reason: '搜索' };
  const high = await a.createTask({ ...shared, priority: 100 });
  const other = await b.createTask(shared);
  expect(other.id).not.toBe(high.id);
  const old = await a.claimTask(high.id, 30_000);
  const ordinary = await cruise('RECOMMEND_JOB');
  vi.setSystemTime(Date.parse(old.task.leaseUntil!) + 1);
  expect((await claim(b))?.task.id).toBe(other.id);
  expect(await claim(b)).toBeUndefined();
  const takeover = await claim();
  expect(takeover?.task).toMatchObject({ id: high.id, priority: 100 });
  expect(takeover!.run.generation).toBeGreaterThan(old.run.generation);
  expect(takeover!.run.parentRunId).toBe(old.run.id);
  expect((await a.getTask(ordinary.id))?.status).toBe('QUEUED');
});
