import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { companyDirectorySchema, jobSchema, preferenceSchema, type Job, type ModelPort } from '@paochi/contracts';
import { createServerApp } from '../../../apps/server/src/http/app.js';
import { SqliteStore } from '../../infrastructure/src/store.js';
import { MainAgent } from '../src/runtime.js';
import { planCruise } from '../src/cruise.js';
import { parsePreferenceWeightSignals } from '../src/preference-weights.js';
import { buildSearchProfile, evaluateMatch, recallCandidates, selectTargetJobsWithLlm } from '../src/recommendation.js';

let db: SqliteStore;
let a: SqliteStore;
beforeEach(() => {
  db = new SqliteStore(':memory:');
  a = db.forUser('a');
});
afterEach(() => db.close());

function meta() {
  const now = new Date().toISOString();
  return { id: randomUUID(), version: 1, createdAt: now, updatedAt: now };
}
function job(company: string, title = '后端开发') {
  return jobSchema.parse({ ...meta(), company, title, text: title, contentHash: randomUUID() });
}
async function say(text: string) {
  const items = parsePreferenceWeightSignals(text);
  if (items.length) await a.adjustPreferenceWeights(items);
  return Object.fromEntries((await a.listPreferenceWeights()).map(w => [w.targetKey, w.score]));
}
function profile(promptText = '后端开发') {
  return buildSearchProfile({ preference: preferenceSchema.parse({ ...meta(), promptText }) });
}
async function plan(store: SqliteStore, names: string[], prompt?: string, callModel = vi.fn(async () => ({ text: '' }))) {
  const companies = names.map(name => companyDirectorySchema.parse({ name, id: randomUUID(), atsUrl: 'https://jobs.example.org' }));
  const result = await planCruise(profile(prompt), companies, [], [], { callModel } as unknown as ModelPort,
    Date.now(), 10, await store.listPreferenceWeights());
  return result.map(c => c.name);
}
async function recall(store: SqliteStore, jobs: Job[]) {
  await store.saveJobs(jobs);
  const task = await store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: '偏好测试',
    payload: { jobIds: jobs.map(j => j.id), cruise: true } });
  return (await recallCandidates({ store }, task)).map(j => j.title);
}
function app() {
  return createServerApp({ store: db, agentUser: { id: 'a', username: 'alice' }, model: null });
}
async function recommend(index: number) {
  const vacancy = job('字节跳动', '后端开发' + index);
  await a.saveJobs([vacancy]);
  const rec = { ...meta(), jobId: vacancy.id, score: 90, reason: '匹配', status: 'PENDING' as const };
  await a.saveRecommendations([rec]);
  return rec;
}
async function dislike(jobId: string, reason?: string) {
  const response = await app().request('/api/v1/recommendations/dislike', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobIds: [jobId], reason }),
  });
  expect(response.status).toBe(200);
}

it('01 明确拒绝公司，选厂与召回都屏蔽别名', async () => {
  const response = await app().request('/api/v1/sessions/messages', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '我不喜欢字节跳动' }) });
  expect(response.status).toBe(200);
  expect(await a.listPreferenceWeights()).toMatchObject([{ targetKey: '字节跳动', score: -80, hardBlock: true }]);
  expect(await plan(a, ['字节跳动', '腾讯'])).toEqual(['腾讯']);
  expect(await recall(a, [job('ByteDance')])).toEqual([]);
});
it('02 Agent 正向并提升规则分', async () => {
  const model = { callModel: vi.fn().mockResolvedValueOnce({
    tool_calls: [{ id: randomUUID(), name: 'adjust_preference_weight', arguments: JSON.stringify({
      items: [{ targetType: 'job_tag', targetKey: '智能体', delta: 60, hardBlock: false }],
    }) }],
  }).mockResolvedValue({ text: '已记录' }) };
  const main = await a.createTask({ type: 'MAIN', sessionId: randomUUID(), reason: 'USER_MESSAGE',
    payload: { text: '我想干Agent开发' } });
  expect((await new MainAgent({ store: a, model }).run(main.id)).status).toBe('SUCCEEDED');
  expect(await a.listPreferenceWeights()).toMatchObject([{ targetKey: 'agent', score: 60, hardBlock: false }]);
  const p = { ...profile('Agent开发'), weights: await a.listPreferenceWeights() };
  expect(evaluateMatch(job('腾讯', 'Agent开发'), p).evidence.preference).toBe(5);
});
it('03 多岗位拒绝', async () => {
  expect(await say('远离HR、财务')).toEqual({ hr_recruiting: -80, finance: -80 });
  expect(await recall(a, ['招聘专员', '总账实习生', '研发'].map(t => job('腾讯', t)))).toEqual(['研发']);
});
it('04 重复推送抱怨累计跨过硬阈值', async () => {
  expect(await say('怎么又给我推前端')).toEqual({ frontend: -50 });
  expect(await say('怎么又给我推前端')).toEqual({ frontend: -100 });
  expect(await recall(a, [job('腾讯', '前端开发')])).toEqual([]);
});
it('05 简称软降权，抱怨不成为方向', async () => {
  expect(await say('字节压力太大了')).toEqual({ 字节跳动: -35 });
  expect(profile('字节压力太大了').roles).toEqual([]);
  expect(await plan(a, ['字节跳动', '腾讯'])).toEqual(['腾讯', '字节跳动']);
});
it('06 多个正向公司直接进入 known', async () => {
  expect(await say('优先看腾讯和影石360')).toEqual({ 腾讯: 60, 影石: 60 });
  const model = vi.fn(async () => ({ text: '1L,2L' }));
  expect((await plan(a, ['Tencent', 'Insta360'], undefined, model)).sort()).toEqual(['Insta360', 'Tencent']);
  expect(model).not.toHaveBeenCalled();
});
it('07 特质硬屏蔽', async () => {
  expect(await say('绝不去外包和纯销售')).toEqual({ 外包: -80, 纯销售: -80 });
  expect(await recall(a, ['外包开发', '纯销售', '非外包开发'].map(t => job('美团', t)))).toEqual(['非外包开发']);
});
it('08 城市正负混合', async () => {
  expect(await say('只看深圳和上海，杭州太远了')).toEqual({ 深圳: 60, 上海: 60, 杭州: -35 });
});
it('09 多公司正负混合', async () => {
  expect(await say('鹅厂、阿里都可以，别推拼多多')).toEqual({ 腾讯: 60, 阿里巴巴: 60, 拼多多: -80 });
});
it('10 两次软抱怨仍可召回', async () => {
  expect(await say('字节压力太大了')).toEqual({ 字节跳动: -35 });
  expect(await say('字节压力太大了')).toEqual({ 字节跳动: -70 });
  expect(await recall(a, [job('抖音')])).toEqual(['后端开发']);
});
it('11 明确改口立即解锁，同句重复别名只算一次', async () => {
  await say('我不喜欢字节跳动');
  expect(await say('其实字节AI组也行，看看字节')).toEqual({ 字节跳动: 60 });
  expect((await a.listPreferenceWeights())[0].hardBlock).toBe(false);
  expect(await plan(a, ['字节跳动'])).toEqual(['字节跳动']);
});
it('12 正向上限与仓储别名合并', async () => {
  await db.adjustPreferenceWeights('a', ['鹅厂', 'Tencent'].map(targetKey => ({ targetType: 'company', targetKey, delta: 60 })));
  expect(await a.listPreferenceWeights()).toMatchObject([{ targetKey: '腾讯', score: 100 }]);
});
it('13 负向下限', async () => {
  await say('远离PDD');
  expect(await say('远离拼多多')).toEqual({ 拼多多: -100 });
});
it('14 不感兴趣立即计入公司与原因', async () => {
  const rec = await recommend(1);
  await dislike(rec.jobId, '外包');
  expect(await say('')).toEqual({ 字节跳动: -20, 外包: -25 });
  expect(await a.listRecommendations({ status: 'DISMISSED' })).toHaveLength(1);
  const second = await recommend(2);
  await dislike(second.jobId);
  await dislike(second.jobId, '外包');
  expect(await say('')).toEqual({ 字节跳动: -40, 外包: -50 });
});
it('15 同公司四次反馈后跳过选厂', async () => {
  for (let i = 0; i < 4; i++) await dislike((await recommend(i)).jobId);
  expect(await say('')).toEqual({ 字节跳动: -80 });
  expect(await plan(a, ['字节跳动'])).toEqual([]);
});
it('16 ACHIEVED 同一次状态变更只加一次', async () => {
  const rec = await recommend(1);
  await a.updateRecommendationStatus(rec.id, 'ACHIEVED');
  await a.updateRecommendationStatus(rec.id, 'ACHIEVED');
  expect(await say('')).toEqual({ 字节跳动: 15 });
});
it('17 否定原文不触发选厂或规则正分', async () => {
  const prompt = '后端开发；不想去字节跳动';
  const model = vi.fn(async () => ({ text: '1L' }));
  expect(await plan(a, ['字节跳动'], prompt, model)).toEqual([]);
  expect(model).toHaveBeenCalledOnce();
  const match = evaluateMatch(job('字节跳动'), profile(prompt));
  expect(match.evidence.role).toBeGreaterThan(0);
  expect(match.evidence.preference).toBe(0);
});
it('18 中性咨询不调整', async () => {
  expect(await say('字节跳动今年秋招什么时候开？')).toEqual({});
  expect(await say('前端工资高吗？')).toEqual({});
  expect(await say('我想去腾讯，需要什么条件？')).toEqual({});
});
it('19 10 挑 0~3 注入正负权重并拒绝模型返回被屏蔽 ID', async () => {
  await say('优先看腾讯，字节压力太大了，远离前端');
  const jobs = [job('腾讯'), job('字节跳动'), job('腾讯', '前端'), ...Array.from({ length: 7 }, (_, i) => job('其他' + i))];
  const invoker = vi.fn(async (_prompt: string) => JSON.stringify({ target_jobs: [95, 60, 100].map((score, i) =>
    ({ id: jobs[i].id, score, reason: '方向匹配', risks: [] })) }));
  const result = await selectTargetJobsWithLlm({ jobs, weights: await a.listPreferenceWeights(), invoker });
  const data = JSON.parse(invoker.mock.calls[0][0].split('\n').at(-1)!);
  expect(data.weights).toEqual(expect.arrayContaining([
    expect.objectContaining({ targetKey: '腾讯', score: 60, effect: '正向' }),
    expect.objectContaining({ targetKey: '字节跳动', score: -35, effect: '降权' }),
    expect.objectContaining({ targetKey: 'frontend', effect: '屏蔽' }),
  ]));
  expect(data.jobs.map((j: Job) => j.id)).not.toContain(jobs[2].id);
  expect(result.map(r => r.id)).toEqual([jobs[0].id, jobs[1].id]);
});
it('20 账号隔离，A 拉黑不影响 B 选厂召回', async () => {
  const b = db.forUser('b');
  await say('别推字节和前端');
  expect(await b.listPreferenceWeights()).toEqual([]);
  expect(await plan(a, ['字节跳动'])).toEqual([]);
  expect(await plan(b, ['字节跳动'])).toEqual(['字节跳动']);
  expect(await recall(a, [job('字节跳动', '前端')])).toEqual([]);
  expect(await recall(b, [job('字节跳动', '前端')])).toEqual(['前端']);
});
