import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type Task,
  type Recommendation,
  type Job,
  type ModelPort,
} from '@paochi/contracts';
import { SqliteStore } from '../../infrastructure/src/store.js';
// @ts-expect-error - RecommendAgent is awaiting Codex implementation
import { RecommendAgent } from '../src/runtime.js';

const UUID_TASK = '00000000-0000-4000-8000-000000000010';
const UUID_SESSION = '00000000-0000-4000-8000-000000000020';
const JOB_ACHIEVED = '00000000-0000-4000-8000-000000000001';
const JOB_VIEWED = '00000000-0000-4000-8000-000000000002';
const JOB_FRESH = '00000000-0000-4000-8000-000000000003';

describe('RecommendAgent: 已投记忆排除与推荐过滤红灯验收 (AC-MEM-02 & AC-REC-05)', () => {
  let directory: string;
  let dbPath: string;
  let store: SqliteStore;
  let sql: DatabaseSync;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-mem-filter-'));
    dbPath = join(directory, 'app.sqlite');
    store = new SqliteStore(dbPath);
    sql = new DatabaseSync(dbPath);
  });

  afterEach(() => {
    sql?.close();
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('RecommendAgent 重排时必须硬性剔除 ACHIEVED (已投) 岗位并保留历史 VIEWED 状态', async () => {
    // 1. 预置 3 个岗位
    const jobs: Job[] = [
      {
        id: JOB_ACHIEVED,
        version: 1,
        createdAt: '2026-11-08T00:00:00.000Z',
        updatedAt: '2026-11-08T00:00:00.000Z',
        title: '资深全栈工程师(已投)',
        company: '腾讯',
        platformJobId: 'qq-001',
        detailUrl: 'https://join.qq.com/1',
        applyUrl: 'https://join.qq.com/1',
        locations: ['深圳'],
        categories: ['技术'],
        responsibilities: '全栈开发',
        requirements: '精通全栈',
        salary: { status: 'known', value: '30k-50k' },
        status: 'OPEN',
        text: '资深全栈工程师岗位详情',
        contentHash: 'hash_job_001',
        sourceId: 'manual',
        sourceKey: 'qq_campus',
      },
      {
        id: JOB_VIEWED,
        version: 1,
        createdAt: '2026-11-08T00:00:00.000Z',
        updatedAt: '2026-11-08T00:00:00.000Z',
        title: '游戏开发工程师(已阅划走)',
        company: '腾讯',
        platformJobId: 'qq-002',
        detailUrl: 'https://join.qq.com/2',
        applyUrl: 'https://join.qq.com/2',
        locations: ['深圳'],
        categories: ['技术'],
        responsibilities: 'C++游戏底层',
        requirements: '精通C++',
        salary: { status: 'known', value: '25k-40k' },
        status: 'OPEN',
        text: '游戏开发工程师详情',
        contentHash: 'hash_job_002',
        sourceId: 'manual',
        sourceKey: 'qq_campus',
      },
      {
        id: JOB_FRESH,
        version: 1,
        createdAt: '2026-11-08T00:00:00.000Z',
        updatedAt: '2026-11-08T00:00:00.000Z',
        title: '前端架构师(全新匹配)',
        company: '腾讯',
        platformJobId: 'qq-003',
        detailUrl: 'https://join.qq.com/3',
        applyUrl: 'https://join.qq.com/3',
        locations: ['深圳'],
        categories: ['技术'],
        responsibilities: '前端基建与架构',
        requirements: '精通前端框架',
        salary: { status: 'known', value: '35k-55k' },
        status: 'OPEN',
        text: '前端架构师岗位详情',
        contentHash: 'hash_job_003',
        sourceId: 'manual',
        sourceKey: 'qq_campus',
      },
    ];

    for (const job of jobs) {
      await store.upsertJob(job);
    }

    // 2. 预置历史推荐记录：一个已投递 (ACHIEVED)，一个已阅划走 (VIEWED)
    const recAchieved: Recommendation = {
      id: '00000000-0000-4000-8000-0000000000a1',
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: JOB_ACHIEVED,
      score: 95,
      reason: '契合度极高',
      status: 'ACHIEVED',
    };
    const recViewed: Recommendation = {
      id: '00000000-0000-4000-8000-0000000000a2',
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: JOB_VIEWED,
      score: 60,
      reason: '技术栈暂不匹配',
      status: 'VIEWED',
    };
    await store.saveRecommendations([recAchieved, recViewed]);

    // 3. 构造 RECOMMEND_JOB 任务，task.reason 携带已投排除记忆
    const task: Task = {
      id: UUID_TASK,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      sessionId: UUID_SESSION,
      type: 'RECOMMEND_JOB',
      subject: { kind: 'conversation', id: UUID_SESSION, version: 1 },
      reason: '对腾讯最新抓取的岗位进行重排打分；排除已投递的岗位资深全栈工程师',
      payload: {
        company: '腾讯',
        excludeJobIds: [JOB_ACHIEVED],
      },
      dedupeKey: `recommend_tencent_${UUID_TASK}`,
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    };
    await store.seedTask(task);

    // 4. Mock 模型返回：模拟调用 rerank_jobs 后调用 push_jobs
    const mockModel: ModelPort = {
      callModel: async () => ({
        tool_calls: [
          {
            id: 'call_push_1',
            name: 'push_jobs',
            arguments: JSON.stringify({
              taskId: UUID_TASK,
              recommendations: [
                {
                  jobId: JOB_FRESH,
                  score: 92,
                  reason: '前端技术栈高度契合',
                },
              ],
            }),
          },
        ],
      }),
    };

    // 5. 实例化 RecommendAgent 并执行任务
    const agent = new RecommendAgent({
      store,
      model: mockModel,
    });

    const result = await agent.run(task.id);
    expect(result.task.status).toBe('SUCCEEDED');

    // 6. 验证持久化层推荐结果：仅允许新岗位进入 PENDING 推荐，绝不包含 ACHIEVED 或 DISLIKE 岗位
    const pendingList = await store.listRecommendations({ status: 'PENDING' });
    expect(pendingList).toHaveLength(1);
    expect(pendingList[0].jobId).toBe(JOB_FRESH);
    expect(pendingList[0].score).toBe(92);

    // 验证旧的已投递与已阅岗位状态未受破坏
    const allRecs = await store.listRecommendations();
    expect(allRecs).toHaveLength(3);
    const achievedJob = allRecs.find((r) => r.jobId === JOB_ACHIEVED);
    expect(achievedJob?.status).toBe('ACHIEVED');
    const viewedJob = allRecs.find((r) => r.jobId === JOB_VIEWED);
    expect(viewedJob?.status).toBe('VIEWED');
  });
});
