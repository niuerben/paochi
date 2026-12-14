import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { jobSchema, type ModelPort, type Resume } from '@paochi/contracts';
import { DefaultTaskGenerator, BackgroundScheduler } from '../../../apps/server/src/scheduler.js';
import { SqliteStore } from '../../infrastructure/src/store.js';
import { createServerApp } from '../../../apps/server/src/http/app.js';
import { analyzeResumeContent } from '../../infrastructure/src/resume-analyzer.js';
import { buildSearchProfile, scoreJobMatch } from '../src/recommendation.js';

const now = new Date().toISOString();
const resume = (content: string): Resume => ({ content, version: 1, isActive: true,
  id: randomUUID(), createdAt: now, updatedAt: now });
const job = (title: string, text: string) => jobSchema.parse({ title, text, company: '示例',
  id: randomUUID(), version: 1, createdAt: now, updatedAt: now, status: 'OPEN', contentHash: randomUUID() });
const finance = '意向岗位：出纳岗\n实习经历\n某有限公司 会计助理\n协助银行对账、编制会计凭证、账务处理\n教育经历\n课程：Python 在财务中的应用';
const dev = '项目经历\nAgent 工具调用、RAG 检索、Python、MCP 服务\nAgent 开发实习生';
const cashier = job('出纳实习生', '银行对账、会计凭证、报销、账务处理');
const developer = job('Agent开发实习生', 'Python、RAG、MCP、Agent 工具调用');
const software = job('后端研发（财务系统方向）实习生', '维护财务系统，用 Python 开发出纳系统和对账功能');

it('classifies by stated intent and real work rather than course or file names', async () => {
  for (const [content, title] of [[finance, '出纳'], [dev, 'Agent 开发实习生'],
    [dev.replace('Agent 开发实习生', '测试开发实习生'), '测试开发实习生'],
    ['求职意向：景观设计师\n专业课程：Python', '景观设计师'],
    ['求职意向\n医学影像技师 / 放射技师', '医学影像技师']]) {
    const analysis = await analyzeResumeContent({ fileName: '无关岗位.pdf', content });
    expect(analysis.direction).toBe(title);
  }
  expect((await analyzeResumeContent({ fileName: '简历.pdf', content: '课程：Python' })).direction).toBe('待确认');
});

it('separates unrelated roles with no preferences, including the industry of a software project', () => {
  for (const [content, expected, other] of [[finance, cashier, developer], [dev, developer, cashier]] as const) {
    const context = { resume: resume(content) };
    expect(scoreJobMatch(expected, context)).toBeGreaterThanOrEqual(60);
    expect(scoreJobMatch(other, context)).toBeLessThan(30);
    expect(scoreJobMatch(software, context)).toBeLessThan(60);
  }
  expect(scoreJobMatch(job('出纳', '硕士及以上'), { resume: resume(finance + ' 本科') })).toBeLessThan(60);
});

it('reuses one analysis across searches and scoring without exposing raw resume data', async () => {
  const store = new SqliteStore(':memory:');
  try {
    const input = { fileName: '个人简历.pdf', content: finance.replace('协助银行', '财务、财务、财务、协助银行') + '\n联系电话 13512345678' };
    const callModel = vi.fn(async () => ({ text: JSON.stringify({
      direction: '出纳', fitRoles: ['出纳', '资金结算', '财务助理'],
      tags: ['银行对账', '凭证', '银行日记账核对', '凭证装订归档', '报税资料准备', 'Excel数据整理'],
    }) }));
    const analysis = await analyzeResumeContent(input, { callModel } as unknown as ModelPort);
    const user = store.createUser('profile', 'password1');
    await store.addResumeLibraryItem({ ...input, ...analysis, fileSizeBytes: 42 }, user.id);
    const scoped = store.forUser(user.id);
    for (let i = 0; i < 2; i++) {
      const task = await new DefaultTaskGenerator(scoped).generateDefaultSearchTask(undefined, user.id);
      expect(task.payload.keywords).toContain('出纳');
      expect(task.payload.keywords).toContain('资金结算');
      expect(JSON.stringify(task.payload)).not.toContain('13512345678');
      expect(task.reason).not.toContain('默认求职偏好');
      const profile = buildSearchProfile({ resume: await scoped.getLatestResume() });
      expect(profile.roles).toContain('资金结算');
      expect(scoreJobMatch(job('财务实习生', '会计凭证、账务处理、财务资料'), { profile })).toBeGreaterThanOrEqual(60);
      expect(scoreJobMatch(job('财务系统后端开发', '软件系统编程'), { profile })).toBeLessThan(30);
    }
    expect(callModel).toHaveBeenCalledTimes(1);
  } finally { store.close(); }
});

it('atomically queues verified matches before a timed-out search resumes, rolling back invalid followups', async () => {
  const store = new SqliteStore(':memory:');
  try {
    const sessionId = randomUUID();
    const task = await store.createTask({ type: 'SEARCH_JOB', reason: '搜索', sessionId, payload: { cruise: true } });
    const { run } = await store.claimTask(task.id, 30000);
    const followupTask = { sessionId, type: 'RECOMMEND_JOB' as const, reason: '推荐',
      payload: { cruise: true, jobIds: [cashier.id] } };
    await expect(store.commitTask(task.id, run.id, 'QUEUED', {
      discoveredJobs: [cashier], followupTask: { ...followupTask, sessionId: randomUUID() },
    })).rejects.toThrow('INVALID_FOLLOWUP');
    expect(await store.getJobById(cashier.id)).toBeUndefined();
    await store.commitTask(task.id, run.id, 'QUEUED', { discoveredJobs: [cashier], followupTask });
    expect(await store.getJobById(cashier.id)).toBeTruthy();
    const next = await store.claimNextTask(['SEARCH_JOB', 'RECOMMEND_JOB'], 30000);
    expect(next?.task.type).toBe('RECOMMEND_JOB');
    expect(next?.task.payload.jobIds).toEqual([cashier.id]);
  } finally { store.close(); }
});

it.each([[finance, cashier], [dev, developer]] as const)(
  'filters the same exported batch for each resume, then recommends before retrying a timeout (%#)',
  async (content, expected) => {
    const store = new SqliteStore(':memory:');
    try {
      const user = store.createUser('example', 'password1');
      const scoped = store.forUser(user.id);
      await scoped.saveResume(resume(content));
      const search = await new DefaultTaskGenerator(scoped).generateDefaultSearchTask(undefined, user.id);
      const company = String(search.payload.company);
      const jobs = [cashier, developer, software].map(({ title, text }) => ({
        title, company, rawSnippet: '岗位职责 ' + text + ' 职位要求 ' + text,
      }));
      const item = { jobId: '', reason: '有直接相关经历', score: 89 };
      const model = { callModel: async (params: { tools?: unknown[] }) => {
        if (!params.tools) return { text: JSON.stringify({ items: [{ ...item, flags: [] }], total: 1 }) };
        return { tool_calls: [{ id: 'push', name: 'push_jobs', arguments: JSON.stringify({ recommendations: [item] }) }] };
      } } as unknown as ModelPort;
      const scheduler = new BackgroundScheduler({ store: scoped, model, createSearchAgent: deps => ({
        run: async (runId: string) => {
          const meta = { version: 1, createdAt: now, updatedAt: now, taskId: search.id };
          await store.saveToolExecution({ ...meta, id: randomUUID(), name: 'exportJobs', callId: 'export',
            inputHash: 'batch', result: { status: 'SUCCESS', fileName: 'jobs.csv', filePath: 'jobs.csv',
              format: 'csv', count: jobs.length, collectionStatus: 'PARTIAL' } });
          await deps.store.commitTask(search.id, runId, 'QUEUED', {
            error: 'RUN_TIMEOUT', checkpoint: { ...meta, id: randomUUID(), runId, context: '', profileVersion: 1,
              phase: 'MODEL', pendingCalls: [], modelCalls: 1, toolCalls: 1,
              messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'export', type: 'function',
                function: { name: 'exportJobs', arguments: JSON.stringify({ jobs }) } }] }] },
          });
        },
      } as never) });
      expect((await scheduler.step())?.status).toBe('QUEUED');
      const saved = await scoped.recallJobs({ status: 'OPEN', limit: 100, offset: 0 });
      expect(saved.map(j => j.title)).toEqual([expected.title]);
      item.jobId = saved[0].id;
      const next = await scheduler.step();
      expect(next?.type).toBe('RECOMMEND_JOB');
      expect(next?.status).toBe('SUCCEEDED');
      const recommendations = await scoped.listRecommendations();
      expect(recommendations.map(rec => rec.jobId)).toEqual([item.jobId]);
      const session = store.createUserSession(user.id);
      const app = createServerApp({ store });
      const list = async () => (await app.request('/api/v1/recommendations', {
        headers: { cookie: 'paochi_session=' + session.token },
      })).json() as Promise<{ data: unknown[] }>;
      expect((await list()).data).toHaveLength(1);
      await store.updateRecommendationStatus(recommendations[0].id, 'ACHIEVED');
      expect((await scoped.listRecommendations())[0].status).toBe('ACHIEVED');
      expect((await list()).data).toHaveLength(0);
      await scheduler.step();
      expect(await store.getQueueDepth(['RECOMMEND_JOB'])).toBe(0);
    } finally { store.close(); }
  },
);

it('reassesses matching jobs orphaned by old searches without replaying the entire library', async () => {
  const store = new SqliteStore(':memory:');
  try {
    const user = store.createUser('backlog', 'password1');
    const scoped = store.forUser(user.id);
    await scoped.saveResume(resume(finance));
    await scoped.upsertJob({ ...cashier, sourceId: 'search' });
    await scoped.upsertJob({ ...developer, sourceId: 'search' });
    const item = { jobId: cashier.id, reason: '会计凭证及银行对账经验', score: 90 };
    const model = { callModel: vi.fn(async (params: { tools?: unknown[] }) => !params.tools
      ? { text: JSON.stringify({ items: [{ ...item, flags: [] }], total: 1 }) }
      : { tool_calls: [{ id: 'push', name: 'push_jobs', arguments: JSON.stringify({ recommendations: [item] }) }] }),
    } as unknown as ModelPort;
    const app = createServerApp({ store, enableLiveSearch: true, model });
    const cookie = 'paochi_session=' + store.createUserSession(user.id).token;
    const res = await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie }, body: '{}' });
    expect(res.status).toBe(200);
    expect((await scoped.listRecommendations()).map(rec => rec.jobId)).toEqual([cashier.id]);
    expect((await store.listTasksByUser(user.id))[0].payload.jobIds).toEqual([cashier.id]);
  } finally { store.close(); }
});

it('retires a queued search using an obsolete profile before it can call the model', async () => {
  const store = new SqliteStore(':memory:');
  try {
    await store.saveResume(resume(finance));
    await store.createTask({ type: 'SEARCH_JOB', sessionId: randomUUID(), reason: '默认求职偏好', payload: { cruise: true } });
    const callModel = vi.fn();
    const scheduler = new BackgroundScheduler({ store, model: { callModel } as unknown as ModelPort });
    expect((await scheduler.step())?.status).toBe('CANCELLED');
    expect(callModel).not.toHaveBeenCalled();
  } finally { store.close(); }
});
