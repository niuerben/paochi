import { describe, it, expect } from 'vitest';
import {
  taskTypeSchema,
  taskSchema,
  runSchema,
  MAIN_AGENT_TOOLS,
  SEARCH_AGENT_TOOLS,
  RECOMMEND_AGENT_TOOLS,
  createTaskInputSchema,
  createTaskOutputSchema,
  rerankJobsInputSchema,
  rerankJobsOutputSchema,
  pushJobsInputSchema,
  updatePreferenceInputSchema,
  updatePreferenceOutputSchema,
  pushJobsOutputSchema,
  recommendationSchema,
  recommendationStatusSchema,
} from '../src/index.js';

const UUID1 = '00000000-0000-4000-8000-000000000001';
const UUID2 = '00000000-0000-4000-8000-000000000002';
const UUID3 = '00000000-0000-4000-8000-000000000003';

describe('双队列与智能体矩阵契约验收', () => {
  it('Task 契约必须包含合法的任务类型枚举 (MAIN, SEARCH_JOB, RECOMMEND_JOB)', () => {
    expect(taskTypeSchema.options).toEqual(['MAIN', 'SEARCH_JOB', 'RECOMMEND_JOB']);

    const validTask = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      sessionId: UUID2,
      type: 'MAIN',
      subject: { kind: 'conversation', id: UUID2, version: 1 },
      reason: '用户前台发起求职',
      payload: { keyword: '前端' },
      dedupeKey: 'dedupe_001',
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    };

    const parsed = taskSchema.parse(validTask);
    expect(parsed.type).toBe('MAIN');

    // 非法类型应抛出校验错误
    expect(() =>
      taskSchema.parse({
        ...validTask,
        type: 'INVALID_JOB_TYPE',
      }),
    ).toThrow();
  });

  it('Run 契约仅作为执行度量快照，不包含状态机 status', () => {
    const validRun = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      taskId: UUID2,
      sessionId: UUID3,
      generation: 1,
      modelCalls: 2,
      toolCalls: 3,
      durationMs: 1200,
    };

    const parsed = runSchema.parse(validRun);
    expect(parsed.modelCalls).toBe(2);
    expect(parsed.toolCalls).toBe(3);
    // 确认 runSchema 形状中绝无 status 属性
    expect('status' in runSchema.shape).toBe(false);
  });

  it('智能体矩阵最小工具集规范约束', () => {
    expect(MAIN_AGENT_TOOLS).toEqual(['create_task', 'get_jobs', 'update_preference']);
    expect(SEARCH_AGENT_TOOLS).toEqual(['webSearch', 'getJobPage', 'exportJobs']);
    expect(RECOMMEND_AGENT_TOOLS).toEqual(['rerank_jobs', 'push_jobs']);
  });

  it('create_task 工具契约输入输出校验', () => {
    const input = createTaskInputSchema.parse({
      type: 'SEARCH_JOB',
      reason: '定时探索新岗位',
      payload: { targetCount: 10 },
    });
    expect(input.type).toBe('SEARCH_JOB');

    const output = createTaskOutputSchema.parse({
      taskId: UUID1,
      type: 'SEARCH_JOB',
      status: 'QUEUED',
    });
    expect(output.status).toBe('QUEUED');
  });

  it('rerank_jobs 工具契约校验', () => {
    const input = rerankJobsInputSchema.parse({
      jobIds: [UUID1, UUID2],
      criteria: { preferredCity: '杭州' },
    });
    expect(input.jobIds).toHaveLength(2);

    const output = rerankJobsOutputSchema.parse({
      items: [
        { jobId: UUID1, score: 95.5, reason: '深度匹配', flags: ['HIGH_MATCH'] },
      ],
      total: 1,
    });
    expect(output.items[0].score).toBe(95.5);
  });

  it('update_preference 工具契约输入输出校验', () => {
    const input = updatePreferenceInputSchema.parse({
      promptText: '期望前端岗位，薪资25k+，只看上海或杭州，排除外包业务',
    });
    expect(input.promptText).toContain('前端');

    const output = updatePreferenceOutputSchema.parse({
      ok: true,
      version: 2,
      updatedAt: '2026-11-13T00:00:00.000Z',
    });
    expect(output.ok).toBe(true);
    expect(output.version).toBe(2);
  });

  it('push_jobs 工具契约校验', () => {
    const input = pushJobsInputSchema.parse({
      recommendations: [
        { jobId: UUID1, score: 92, reason: '技术栈契合度极高' },
      ],
    });
    expect(input.recommendations).toHaveLength(1);

    const output = pushJobsOutputSchema.parse({
      ok: true,
      count: 1,
      recommendationIds: [UUID3],
    });
    expect(output.ok).toBe(true);
  });

  it('recommendations 实体必须仅保留 PENDING、VIEWED 与 ACHIEVED 状态', () => {
    expect(recommendationStatusSchema.options).toEqual(['PENDING', 'VIEWED', 'ACHIEVED']);

    const achievedRec = recommendationSchema.parse({
      id: UUID1,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: UUID2,
      score: 88,
      reason: '高薪优质岗位',
      status: 'ACHIEVED',
    });
    expect(achievedRec.status).toBe('ACHIEVED');

    const viewedRec = recommendationSchema.parse({
      id: UUID3,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: UUID2,
      score: 60,
      reason: '已阅划走，后续偏好调整后可重新评估',
      status: 'VIEWED',
    });
    expect(viewedRec.status).toBe('VIEWED');
  });
});
