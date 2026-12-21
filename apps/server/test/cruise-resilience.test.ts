import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
import { jobSchema, type ModelPort } from '@paochi/contracts';
import * as browser from '../../../packages/infrastructure/src/browser.js';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { createServerApp } from '../src/http/app.js';
import { BackgroundScheduler, DefaultTaskGenerator } from '../src/scheduler.js';

let dir: string;
let db: SqliteStore;
type Call = ModelPort['callModel'];
const empty = async () => ({ text: '{"target_jobs":[]}' });
const meta = () => ({ id: randomUUID(), version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 21, 1, 30));
  vi.stubEnv('CRUISE_TASK_MAX_MINUTES', '45');
  vi.stubEnv('CRUISE_STALL_RUNS', '1');
  dir = mkdtempSync(join(tmpdir(), 'paochi-resilience-'));
  db = new SqliteStore(join(dir, 'test.sqlite'));
  vi.spyOn(browser, 'readOfficialJobs').mockResolvedValue([]);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function server(callModel: Call | null, budget = 3) {
  return createServerApp({ store: db, enableLiveSearch: true, env: { CRUISE_MAX_COMPANIES: String(budget) },
    model: callModel ? { callModel } as unknown as ModelPort : null });
}

function account(app: ReturnType<typeof server>, username = 'alice') {
  const password = 'test-password';
  const { id } = db.createUser(username, password);
  const owner = createHash('sha256').update(id).digest('hex');
  let cookie = 'paochi_session=' + db.createUserSession(id).token;
  const post = (path: string, body: object) => app.request('/api/v1/' + path, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return {
    id, owner, store: db.forUser(id),
    history: () => db.listTasksByUser(id, 100),
    plan: () => db.getCruiseState(owner, '未指定').find(s => s.company === '@plan'),
    request: (reason = 'MANUAL') => post('cruise/trigger', { reason }),
    async trigger(reason = 'MANUAL') {
      const response = await this.request(reason);
      expect(response.status).toBe(200);
      return (await response.json()).data;
    },
    async logout() {
      expect((await post('auth/logout', {})).status).toBe(200);
      expect(db.hasActiveSession(id)).toBe(false);
    },
    async login() {
      const response = await post('auth/login', { username, password });
      expect(response.status).toBe(200);
      cookie = response.headers.get('set-cookie')!.split(';')[0];
      expect(db.hasActiveSession(id)).toBe(true);
    },
  };
}
type User = ReturnType<typeof account>;
function search(u: User, company = '甲公司', extra = {}) {
  return u.store.createTask({ sessionId: randomUUID(), type: 'SEARCH_JOB', reason: '巡航',
    payload: { cruise: true, company, ownerKey: u.owner, outputDir: dir, ...extra } });
}
function scheduler(u: User, callModel: Call) {
  return new BackgroundScheduler({ store: u.store, model: { callModel } });
}
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
async function exportBatch(taskId: string, count: number, company = '甲公司') {
  const batch = { ...meta(), taskId, company, sourceUrl: 'https://example.com/jobs',
    matchedCount: count, rejectedCount: 0, errors: [],
    jobs: Array.from({ length: count }, (_, i) => ({
      company, title: '开发工程师' + i, url: 'https://example.com/jobs/' + i,
      platformJobId: String(i), rawSnippet: '职责：开发，要求：编程',
    })) };
  await db.saveJobBatch(batch);
  return { tool_calls: [{ id: randomUUID(), name: 'exportJobs', arguments: JSON.stringify({
    format: 'csv', outputPath: join(dir, 'jobs.csv'), batchRefs: [batch.id], collectionStatus: 'COMPLETE',
  }) }] };
}
function pages() {
  vi.spyOn(chromium, 'launch').mockResolvedValue({
    newContext: async () => ({}), close: async () => {},
  } as unknown as Awaited<ReturnType<typeof chromium.launch>>);
  return vi.spyOn(browser, 'readJobDetail').mockImplementation(async (_, url) =>
    ({ text: '开发职责、岗位要求 ' + url, closed: false }));
}

it('01 DETAILS_PENDING 从 DONE 回执续核且只级联新增岗位', async () => {
  const u = account(server(null));
  const task = await search(u);
  const detail = pages();
  detail.mockImplementationOnce(async () => {
    await vi.advanceTimersByTimeAsync(61_000);
    return { text: '开发职责、岗位要求', closed: false };
  });
  const model = vi.fn(() => exportBatch(task.id, 4));
  const first = await scheduler(u, model).step();
  expect(first).toMatchObject({ status: 'QUEUED', error: 'DETAILS_PENDING' });
  expect((await db.getLatestCheckpoint(task.id))?.phase).toBe('DONE');
  const checked = (first!.payload.cruiseProgress as { checkedIds: string[] }).checkedIds;
  expect(checked).toHaveLength(3);
  expect(detail).toHaveBeenCalledTimes(3);
  const recommendations = async () => (await u.history()).filter(t => t.type === 'RECOMMEND_JOB');
  const [prior] = await recommendations();
  expect(prior.payload.jobIds).toEqual(expect.arrayContaining(checked));
  // 推荐任务优先级更高，先消费第一批。
  await scheduler(u, empty).step();
  const resumeModel = vi.fn(empty);
  expect(await scheduler(u, resumeModel).step()).toMatchObject({ id: task.id, status: 'SUCCEEDED' });
  expect(resumeModel).not.toHaveBeenCalled();
  expect(detail.mock.calls.map(c => c[1]).sort()).toEqual([0,1,2,3].map(i => 'https://example.com/jobs/' + i));
  const next = (await recommendations()).filter(t => t.id !== prior.id);
  expect(next).toHaveLength(1);
  const ids = next[0].payload.jobIds as string[];
  expect(ids).toHaveLength(1);
  expect(checked).not.toContain(ids[0]);
  expect((await u.store.getJobById(ids[0]))?.title).toBe('开发工程师3');
});

it('02 缺少详情续核检查点时立即熔断', async () => {
  const u = account(server(null));
  await search(u, '甲公司', { cruiseProgress: { detailsPending: true, uniqueJobs: 1, checkedIds: [], stalledRuns: 0 } });
  const model = vi.fn(empty);
  const worker = scheduler(u, model);
  expect(await worker.step()).toMatchObject({ status: 'FAILED', error: 'CHECKPOINT_CONFLICT' });
  expect(await worker.step()).toBeUndefined();
  expect(model).not.toHaveBeenCalled();
});

it('03 有效租约锁定，过期接管，迟到的异常不得覆盖新 Run', async () => {
  pages();
  const entered = gate(), finish = gate();
  const u = account(server(() => exportBatch(task.id, 1)));
  const task = await search(u);
  const old = scheduler(u, async () => {
    entered.release();
    await finish.wait;
    throw new Error('late disconnect');
  }).step().catch(error => error);
  await entered.wait;
  const before = (await db.getTask(task.id))!;
  try {
    expect(await u.trigger()).toMatchObject({ locked: true, pushedCount: 0 });
    vi.setSystemTime(Date.parse(before.leaseUntil!) + 1);
    await u.trigger();
    expect(await db.getTask(task.id)).toMatchObject({ status: 'SUCCEEDED' });
  } finally {
    finish.release();
    await old;
  }
  const after = (await db.getTask(task.id))!;
  expect(after.lastRunId).not.toBe(before.lastRunId);
  expect(after.generation).toBeGreaterThan(before.generation);
  expect(after.status).toBe('SUCCEEDED');
});

async function seed(u: User) {
  const job = jobSchema.parse({ ...meta(), title: 'Agent 研发实习生', company: '甲公司',
    text: 'Agent 研发实习生 Python RAG MCP LangGraph Tool Call', contentHash: randomUUID() });
  await u.store.saveJobs([job]);
  await u.store.saveResume({ ...meta(), isActive: true, content: '2027届本科在读 Python RAG MCP LangGraph Tool Call' });
  await u.store.savePreference({ ...meta(), promptText: 'Agent 开发实习生' });
  return job;
}

it('04 同版本只补评一次，偏好升级后重新补评', async () => {
  const reviewed: string[][] = [];
  const u = account(server(async ({ messages }) => {
    const text = (messages.at(-1) as { content: string }).content;
    if (text.includes('target_jobs')) reviewed.push(JSON.parse(text.split('\n').at(-1)!).jobs.map((j: { id: string }) => j.id));
    return { text: text.includes('target_jobs') ? '{"target_jobs":[]}' : '1L' };
  }));
  const job = await seed(u);
  await u.trigger();
  expect((await u.history()).map(t => t.type)).toEqual(['RECOMMEND_JOB']);
  await u.trigger();
  expect(reviewed).toEqual([[job.id]]);
  vi.setSystemTime(Date.now() + 1000);
  await u.store.savePreference({ ...meta(), version: 2, promptText: 'Agent 开发实习生 上海' });
  await u.trigger();
  expect(reviewed).toEqual([[job.id], [job.id]]);
});

it('05 未捕获异常释放心跳，冷却失败企业一小时并推进下一家', async () => {
  const u = account(server(null));
  const first = await search(u);
  const second = await search(u, '乙公司');
  pages();
  const worker = scheduler(u, vi.fn<Call>(() => exportBatch(second.id, 1, '乙公司'))
    .mockRejectedValueOnce(new Error('browser disconnected')));
  const timers = vi.getTimerCount();
  expect(await worker.step()).toMatchObject({ id: first.id, status: 'FAILED', error: 'browser disconnected' });
  expect(vi.getTimerCount()).toBe(timers);
  const state = db.getCruiseState(u.owner, '未指定').find(s => s.company === '甲公司');
  expect(await worker.step()).toMatchObject({ id: second.id, status: 'SUCCEEDED' });
  expect(state).toMatchObject({ failure: true, dueAt: Date.now() + 3600000 });
});

it.each(['stall', 'deadline'])('06 无进展和超时硬熔断 %s', async mode => {
  const u = account(server(null));
  vi.stubEnv('CRUISE_STALL_RUNS', '2');
  vi.stubEnv('CRUISE_TASK_MAX_MINUTES', '1');
  await search(u);
  const worker = scheduler(u, async () => {
    if (mode === 'stall') return { text: '暂无进展' };
    vi.setSystemTime(Date.now() + 61_000);
    throw new Error('RUN_TIMEOUT');
  });
  if (mode === 'stall') expect(await worker.step()).toMatchObject({ status: 'QUEUED' });
  expect(await worker.step()).toMatchObject({ status: 'FAILED',
    error: mode === 'stall' ? 'CRUISE_NO_PROGRESS' : 'CRUISE_TIME_LIMIT' });
  expect(await worker.step()).toBeUndefined();
});

it('07 未配置模型时跳过搜索，已有补评任务走规则兜底', async () => {
  const u = account(server(null));
  expect(await u.trigger()).toMatchObject({ skippedCompanies: ['请配置模型'] });
  expect(await u.history()).toEqual([]);
  const job = await seed(u);
  await u.store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: '补评',
    payload: { cruise: true, jobIds: [job.id] } });
  expect(await u.trigger()).toMatchObject({ pushedCount: 1 });
  expect(await u.store.listRecommendations()).toMatchObject([{ jobId: job.id, reason: expect.stringMatching(/^规则兜底匹配/) }]);
  expect(await u.history()).toMatchObject([{ type: 'RECOMMEND_JOB', status: 'SUCCEEDED' }]);
});

it('08 简历重分析中登出，旧分析和简历版本保持原样', async () => {
  const entered = gate(), finish = gate();
  const app = server(async () => {
    entered.release();
    await finish.wait;
    return { text: JSON.stringify({ direction: '后端开发', score: 90, summary: '新结果' }) };
  });
  const u = account(app);
  await db.addResumeLibraryItem({
    fileName: 'resume.pdf', fileSizeBytes: 120, direction: '待确认', score: 50,
    summary: '已完成简历内容解析', fitRoles: [], targetCompanies: '', tags: [],
    content: '求职意向：后端开发。熟悉 Java、MySQL、Redis 和分布式服务。',
  }, u.id);
  const before = u.store.listResumeLibrary();
  expect(before).toHaveLength(1);
  const resume = await u.store.getLatestResume();
  app.onError((error, c) => c.text(error.message, 500));
  const pending = u.request();
  await entered.wait;
  try { await u.logout(); } finally { finish.release(); }
  expect(await (await pending).text()).toBe('SESSION_ENDED');
  expect(u.store.listResumeLibrary()).toEqual(before);
  expect(await u.store.getLatestResume()).toEqual(resume);
  expect(await u.history()).toEqual([]);
  expect(db.getCruiseState(u.owner, '后端开发')).toEqual([]);
});

it('08 游客拒绝，规划中登出阻止写入，重登后解锁', async () => {
  const entered = gate(), finish = gate();
  const app = server(async () => { entered.release(); await finish.wait; return { text: '1M' }; });
  const guest = await app.request('/api/v1/cruise/trigger', { method: 'POST' });
  expect(guest.status).toBe(401);
  expect(await guest.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  const u = account(app);
  const resumes = u.store.listResumeLibrary();
  const errors: string[] = [];
  app.onError((error, c) => { errors.push(error.message); return c.text(error.message, 500); });
  const pending = u.request();
  await entered.wait;
  try { await u.logout(); } finally { finish.release(); }
  await pending;
  expect(errors).toEqual(['SESSION_ENDED']);
  expect(u.store.listResumeLibrary()).toEqual(resumes);
  expect(await u.history()).toEqual([]);
  expect(u.plan()).toBeUndefined();
  await u.login();
  expect((await u.trigger()).locked).not.toBe(true);
  expect(u.plan()?.used).toBe(1);
});

it('09 定时巡航跳过离线账号，重登后用户锁、计划、任务及预算隔离', async () => {
  const entered = gate(), finish = gate();
  let pause = false;
  const app = server(async ({ tools }) => {
    if (pause && !tools) { entered.release(); await finish.wait; }
    return { text: '1M,2M' };
  });
  const a = account(app), b = account(app, 'bob');
  await a.logout();
  // 与 index.ts 的定时入口相同，按真实会话与开关派发。
  for (const u of [a, b]) {
    const settings = await db.getCruiseSettings(u.id);
    if (db.hasActiveSession(u.id) && settings.enabled && settings.scheduledSearch) await u.trigger('SCHEDULED');
  }
  expect(await a.history()).toEqual([]);
  expect(a.plan()).toBeUndefined();
  expect(b.plan()?.used).toBe(1);
  await a.login();
  pause = true;
  const running = a.trigger();
  await entered.wait;
  try {
    expect(await a.trigger()).toMatchObject({ locked: true, pushedCount: 0 });
    expect((await b.trigger()).locked).not.toBe(true);
    expect(b.plan()?.used).toBe(2);
    expect(a.plan()).toBeUndefined();
  } finally { finish.release(); await running; }
  expect(a.plan()?.used).toBe(1);
  for (const [user, count] of [[a, 1], [b, 2]] as const) {
    const tasks = await user.history();
    expect(tasks).toHaveLength(count);
    for (const t of tasks) expect(t.payload.ownerKey).toBe(user.owner);
  }
});

it('10 凌晨静默只拦定时请求，当日预算耗尽不再建任务', async () => {
  const u = account(server(async () => ({ text: '1M' }), 1));
  await u.store.saveCruiseSettings({ quietModeEnabled: true, quietStart: 23, quietEnd: 7 });
  expect(await u.trigger('SCHEDULED')).toMatchObject({ deferredQuietMode: true });
  expect(await u.history()).toHaveLength(0);
  expect(await u.trigger()).toMatchObject({ deferredQuietMode: false });
  expect(u.plan()?.used).toBe(1);
  expect(await u.history()).toMatchObject([{ type: 'SEARCH_JOB' }]);
  await u.trigger();
  expect(await u.history()).toHaveLength(1);
  expect(u.plan()?.used).toBe(1);
});

it('10 取消计划内搜索后重新规划，保留已花预算', async () => {
  let plans = 0;
  const u = account(server(async ({ tools }) => {
    if (!tools) plans++;
    return { text: '1M,2M' };
  }));
  const [company] = await db.listCompanies(1);
  const now = Date.now();
  db.saveCruiseState(u.owner, { company: '@plan', role: '未指定', checkedAt: now, firstAt: now,
    dueAt: now + 86400000, used: 1, plan: [] });
  await new DefaultTaskGenerator(u.store).generateDefaultSearchTask(company, u.id);
  vi.setSystemTime(now + 1000);
  db.cancelUserTasks(u.id);
  expect(await u.history()).toMatchObject([{ status: 'CANCELLED' }]);
  await u.trigger();
  expect(plans).toBe(1);
  expect(u.plan()?.used).toBe(2);
  expect(await u.history()).toHaveLength(2);
});
