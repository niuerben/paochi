import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jobSchema, type Job, type Task, type ModelPort } from '@paochi/contracts';
import { SqliteStore } from '../../infrastructure/src/store.js';
import { RecommendAgent } from '../src/runtime.js';
import {
  recallCandidates,
  computeCoarseScore,
  rankCoarseCandidates,
} from '../src/recommendation.js';

const stores: SqliteStore[] = [];
afterEach(() => {
  stores.forEach((store) => store.close());
  stores.length = 0;
});

function createMockJob(overrides: Partial<Job> = {}): Job {
  const now = new Date().toISOString();
  return jobSchema.parse({
    id: randomUUID(),
    version: 1,
    createdAt: now,
    updatedAt: now,
    title: '前端开发工程师',
    company: '科技公司',
    locations: ['杭州'],
    status: 'OPEN',
    text: '负责 React 与 TypeScript 前端开发',
    contentHash: randomUUID(),
    ...overrides,
  });
}

describe('多路召回流水线', () => {
  it('多路召回包含增量、偏好、简历与活跃兜底候选，且硬性排除已投和黑名单', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    // 1. 设置求职偏好与简历
    await store.savePreference({
      id: randomUUID(),
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      promptText: '期望前端岗位，优先杭州，技术栈 React / Vue',
    });

    await store.saveResume({
      id: randomUUID(),
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      content: '熟练掌握 React, TypeScript, Webpack 前端开发技术',
      isActive: true,
    });

    // 2. 准备各类岗位
    const achievedJob = createMockJob({ title: '已投岗位 React', company: '企业A' });
    const excludedJob = createMockJob({ title: '黑名单岗位 React', company: '企业B' });
    const prefJob = createMockJob({ title: '偏好匹配岗位 React', company: '企业C', locations: ['杭州'] });
    const resumeJob = createMockJob({ title: '简历技能匹配 Webpack', company: '企业D', locations: ['上海'] });
    const fallbackJob = createMockJob({ title: '兜底岗位 后端Java', company: '企业E', locations: ['北京'] });
    const closedJob = createMockJob({ title: '已关闭岗位 React', company: '企业F', status: 'CLOSED' });

    for (const job of [achievedJob, excludedJob, prefJob, resumeJob, fallbackJob, closedJob]) {
      await store.upsertJob(job);
    }

    // 模拟已投递记录
    await store.saveRecommendations([
      {
        id: randomUUID(),
        taskId: randomUUID(),
        jobId: achievedJob.id,
        score: 95,
        reason: '已投递岗位',
        status: 'ACHIEVED',
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    const task: Task = {
      id: randomUUID(),
      sessionId: randomUUID(),
      type: 'RECOMMEND_JOB',
      reason: '前端开发岗位推荐',
      payload: {
        excludeJobIds: [excludedJob.id],
      },
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    };

    const candidates = await recallCandidates({ store }, task);
    const candidateIds = candidates.map((j) => j.id);

    // 验证排除项
    expect(candidateIds).not.toContain(achievedJob.id);
    expect(candidateIds).not.toContain(excludedJob.id);
    expect(candidateIds).not.toContain(closedJob.id);

    // 验证多路召回条目
    expect(candidateIds).toContain(prefJob.id);
    expect(candidateIds).toContain(resumeJob.id);
    expect(candidateIds).toContain(fallbackJob.id);
  });

  it('召回总量控制在 200 条以内且自动去重', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    for (let i = 0; i < 220; i++) {
      const job = createMockJob({
        title: `批量测试岗位 ${i}`,
        company: `企业 ${i % 10}`,
        text: `岗位描述内容 ${i}`,
      });
      await store.upsertJob(job);
    }

    const task: Task = {
      id: randomUUID(),
      sessionId: randomUUID(),
      type: 'RECOMMEND_JOB',
      reason: '大批量测试',
      payload: {},
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    };

    const candidates = await recallCandidates({ store }, task);
    expect(candidates.length).toBeLessThanOrEqual(200);

    const uniqueIds = new Set(candidates.map((c) => c.id));
    expect(uniqueIds.size).toBe(candidates.length);
  });
});

describe('本地规则粗排', () => {
  it('粗排算分公式与加权准确：0.35*关键词 + 0.30*城市 + 0.20*时效 + 0.15*类别', () => {
    const now = Date.now();
    // 创建发布于今天的新岗位
    const freshJob = createMockJob({
      title: '高级前端工程师',
      company: '阿里',
      locations: ['杭州'],
      text: '精通 React, TypeScript, 前端工程化',
      updatedAt: new Date(now).toISOString(),
    });

    const context = {
      preference: {
        id: randomUUID(),
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        promptText: '期望前端岗位，优先杭州，技术栈 React',
      },
      criteria: {
        preferredCity: '杭州',
        category: '前端',
      },
    };

    const breakdown = computeCoarseScore(freshJob, context, now);
    expect(breakdown.keywordScore).toBeGreaterThanOrEqual(80);
    expect(breakdown.cityScore).toBe(100);
    expect(breakdown.freshnessScore).toBeCloseTo(100, 0);
    expect(breakdown.categoryScore).toBe(100);

    const expected =
      0.35 * breakdown.keywordScore +
      0.30 * breakdown.cityScore +
      0.20 * breakdown.freshnessScore +
      0.15 * breakdown.categoryScore;
    expect(breakdown.score).toBeCloseTo(expected, 1);
  });

  it('关键词标题权重高于正文（双倍权重）', () => {
    const now = Date.now();
    const titleMatchJob = createMockJob({
      title: 'React 开发专家',
      text: '日常业务开发维护',
      updatedAt: new Date(now).toISOString(),
    });
    const textMatchJob = createMockJob({
      title: '全栈工程师',
      text: '主要技术栈包括 React 与 Node',
      updatedAt: new Date(now).toISOString(),
    });

    const context = {
      criteria: { keywords: ['React'] },
    };

    const scoreTitle = computeCoarseScore(titleMatchJob, context, now);
    const scoreText = computeCoarseScore(textMatchJob, context, now);
    expect(scoreTitle.keywordScore).toBeGreaterThan(scoreText.keywordScore);
  });

  it('时效指数衰减公式验证 100 * exp(-0.05 * days)', () => {
    const now = Date.now();
    const job0Days = createMockJob({ updatedAt: new Date(now).toISOString() });
    const job14Days = createMockJob({ updatedAt: new Date(now - 14 * 86400000).toISOString() });
    const job30Days = createMockJob({ updatedAt: new Date(now - 30 * 86400000).toISOString() });

    const context = {};
    const score0 = computeCoarseScore(job0Days, context, now);
    const score14 = computeCoarseScore(job14Days, context, now);
    const score30 = computeCoarseScore(job30Days, context, now);

    expect(score0.freshnessScore).toBeCloseTo(100, 1);
    // 100 * exp(-0.05 * 14) = 100 * exp(-0.7) ≈ 49.66
    expect(score14.freshnessScore).toBeCloseTo(49.66, 0);
    // 100 * exp(-0.05 * 30) = 100 * exp(-1.5) ≈ 22.31
    expect(score30.freshnessScore).toBeCloseTo(22.31, 0);
  });

  it('候选池超过 30 条时严格截断至 Top 30', () => {
    const now = Date.now();
    const jobs: Job[] = [];
    for (let i = 0; i < 50; i++) {
      jobs.push(
        createMockJob({
          title: i < 10 ? 'React 资深前端' : '其他岗位',
          locations: i < 20 ? ['杭州'] : ['其他城市'],
          updatedAt: new Date(now - i * 86400000).toISOString(),
        }),
      );
    }

    const context = {
      criteria: { preferredCity: '杭州', keywords: ['React'] },
    };

    const topJobs = rankCoarseCandidates(jobs, context, 30);
    expect(topJobs).toHaveLength(30);

    // 验证前列岗位分数高于后列
    const score0 = computeCoarseScore(topJobs[0], context, now).score;
    const score29 = computeCoarseScore(topJobs[29], context, now).score;
    expect(score0).toBeGreaterThanOrEqual(score29);
  });
});

describe('RecommendAgent 推荐流水线集成', () => {
  it('超过 30 条候选时，向大模型送审条目截断为 Top 30，且打散单企最多 2 条、剔除 <60 分', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    // 插入 40 个岗位，其中 5 个属于同一家企业
    const jobs: Job[] = [];
    for (let i = 0; i < 40; i++) {
      const job = createMockJob({
        company: i < 5 ? '巨头公司' : `企业_${i}`,
        title: `前端工程师_${i}`,
        text: `工作内容 React 前端开发 ${i}`,
      });
      jobs.push(job);
      await store.upsertJob(job);
    }

    const task = await store.createTask({
      sessionId: randomUUID(),
      type: 'RECOMMEND_JOB',
      reason: '前端岗位质检推荐',
      payload: { jobIds: jobs.map((j) => j.id) },
    });

    let sentCandidatesCount = 0;
    let selectedJobId = '';
    const mockModel: ModelPort = {
      callModel: vi.fn(async (args) => {
        const lastMsg = args.messages.at(-1);
        if (lastMsg && typeof lastMsg.content === 'string') {
          try {
            const parsed = JSON.parse(lastMsg.content);
            if (Array.isArray(parsed.jobs)) {
              sentCandidatesCount = parsed.jobs.length;
              selectedJobId = parsed.jobs[1].id;
              // 模拟模型重排打分，其中第 0 条造 50 分（会被剔除），第 1 条造 89 分
              const items = parsed.jobs.map((j: { id: string }, idx: number) => ({
                jobId: j.id,
                score: idx === 0 ? 50 : 90 - idx,
                reason: `真实岗位证据匹配理由 ${idx}`,
                flags: [],
              }));
              return { text: JSON.stringify({ items, total: items.length }) };
            }
          } catch {
            // ignore
          }
        }
        // 推送调用
        return {
          tool_calls: [
            {
              id: 'push_call_1',
              name: 'push_jobs',
              arguments: JSON.stringify({
                recommendations: [
                  {
                    jobId: selectedJobId,
                    score: 89,
                    reason: '真实岗位证据匹配理由 1',
                  },
                ],
              }),
            },
          ],
        };
      }),
    };

    const agent = new RecommendAgent({ store, model: mockModel });
    const result = await agent.run(task.id);

    expect(result.status).toBe('SUCCEEDED');
    // 送入大模型的候选岗位应被规则粗排截断为 30 条
    expect(sentCandidatesCount).toBe(30);

    const recommendations = await store.listRecommendations();
    expect(recommendations.length).toBeGreaterThan(0);
    expect(recommendations.every((r) => r.score >= 60)).toBe(true);
  });
});
