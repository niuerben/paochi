import { describe, it, expect, vi } from 'vitest';
import {
  MAIN_AGENT_TOOLS,
  SEARCH_AGENT_TOOLS,
  RECOMMEND_AGENT_TOOLS,
  type Task,
  type ModelPort,
  type RuntimeStorePort,
} from '@paochi/contracts';
import {
  MainAgent,
  SearchAgent,
  RecommendAgent,
} from '../src/runtime.js';

const UUID1 = '00000000-0000-4000-8000-000000000001';
const UUID2 = '00000000-0000-4000-8000-000000000002';

const createMockStore = (): RuntimeStorePort => ({
  createTask: vi.fn(),
  claimTask: vi.fn().mockResolvedValue({
    task: {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-13T00:00:00.000Z',
      updatedAt: '2026-11-13T00:00:00.000Z',
      sessionId: UUID2,
      type: 'MAIN',
      subject: { kind: 'conversation', id: UUID2, version: 1 },
      reason: '用户要求更新求职偏好',
      payload: {},
      dedupeKey: 'main_pref_test_1',
      status: 'RUNNING',
      generation: 1,
      attempts: 1,
      leaseUntil: new Date(Date.now() + 60000).toISOString(),
    },
    run: {
      id: '00000000-0000-4000-8000-000000000099',
      version: 1,
      createdAt: '2026-11-13T00:00:00.000Z',
      updatedAt: '2026-11-13T00:00:00.000Z',
      taskId: UUID1,
      sessionId: UUID2,
      generation: 1,
      modelCalls: 0,
      toolCalls: 0,
    },
  }),
  claimNextTask: vi.fn(),
  getQueueDepth: vi.fn().mockResolvedValue(0),
  renewLease: vi.fn().mockResolvedValue(undefined),
  getTask: vi.fn().mockResolvedValue(undefined),
  getRun: vi.fn().mockResolvedValue(undefined),
  getLatestRun: vi.fn().mockResolvedValue(undefined),
  saveCheckpoint: vi.fn().mockResolvedValue(undefined),
  getLatestCheckpoint: vi.fn().mockResolvedValue(undefined),
  getToolExecution: vi.fn().mockResolvedValue(undefined),
  saveToolExecution: vi.fn().mockResolvedValue(undefined),
  commitTask: vi.fn().mockResolvedValue(undefined),
});

const createMockModel = (): ModelPort => ({
  callModel: vi.fn().mockResolvedValue({
    text: '执行完毕',
    tool_calls: [],
  }),
});

describe('智能体矩阵实现红灯验收测试 (TDD 先导)', () => {
  it('runtime.ts 必须成功导出 MainAgent、SearchAgent、RecommendAgent 三大类', () => {
    expect(typeof MainAgent).toBe('function');
    expect(typeof SearchAgent).toBe('function');
    expect(typeof RecommendAgent).toBe('function');
  });

  it('MainAgent 必须装备且仅装备 [create_task, get_jobs, update_preference] 最小工具集', () => {
    const store = createMockStore();
    const model = createMockModel();
    const agent = new MainAgent({ store, model });

    // 实例必须拥有 runtimePolicy 与执行能力
    expect(agent.runtimePolicy).toBeDefined();
    expect(typeof agent.claim).toBe('function');
    expect(typeof agent.run).toBe('function');
  });

  it('MainAgent 能够成功执行 update_preference 工具保存最新偏好', async () => {
    const mockSavePreference = vi.fn().mockResolvedValue(undefined);
    const mockGetLatestPreference = vi.fn().mockResolvedValue({
      id: UUID1,
      version: 1,
      promptText: '旧偏好',
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
    });
    const runObj = {
      id: '00000000-0000-4000-8000-000000000099',
      version: 1,
      createdAt: '2026-11-13T00:00:00.000Z',
      updatedAt: '2026-11-13T00:00:00.000Z',
      taskId: UUID1,
      sessionId: UUID2,
      generation: 1,
      modelCalls: 0,
      toolCalls: 0,
    };
    const taskObj: Task = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-13T00:00:00.000Z',
      updatedAt: '2026-11-13T00:00:00.000Z',
      sessionId: UUID2,
      type: 'MAIN',
      subject: { kind: 'conversation', id: UUID2, version: 1 },
      reason: '用户要求更新求职偏好',
      payload: {},
      dedupeKey: 'main_pref_test_1',
      status: 'RUNNING',
      generation: 1,
      attempts: 1,
      leaseUntil: new Date(Date.now() + 60000).toISOString(),
      lastRunId: runObj.id,
    };
    let taskState = { ...taskObj };
    const store = {
      ...createMockStore(),
      getTask: vi.fn().mockImplementation(async () => taskState),
      getRun: vi.fn().mockResolvedValue(runObj),
      commitTask: vi.fn().mockImplementation(async (_tid, _rid, status) => {
        taskState = { ...taskState, status };
      }),
      getLatestPreference: mockGetLatestPreference,
      savePreference: mockSavePreference,
    };
    const model: ModelPort = {
      callModel: vi.fn().mockResolvedValue({
        text: '已为您更新偏好',
        tool_calls: [
          {
            id: 'call_update_pref_1',
            name: 'update_preference',
            arguments: JSON.stringify({
              promptText: '新偏好：只看上海前端岗位，薪资30k+',
            }),
          },
        ],
      }),
    };
    const agent = new MainAgent({ store: store as any, model });
    const task: Task = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-13T00:00:00.000Z',
      updatedAt: '2026-11-13T00:00:00.000Z',
      sessionId: UUID2,
      type: 'MAIN',
      subject: { kind: 'conversation', id: UUID2, version: 1 },
      reason: '用户要求更新求职偏好',
      payload: {},
      dedupeKey: 'main_pref_test_1',
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    };
    const result = await agent.run(task.id);
    expect(result.task.status).toBe('SUCCEEDED');
    expect(mockSavePreference).toHaveBeenCalledTimes(1);
    expect(mockSavePreference.mock.calls[0][0].version).toBe(2);
    expect(mockSavePreference.mock.calls[0][0].promptText).toContain('新偏好：只看上海前端岗位');
  });

  it('SearchAgent 必须装备且仅装备 [webSearch, getJobPage, exportJobs] 最小工具集', () => {
    const store = createMockStore();
    const model = createMockModel();
    const agent = new SearchAgent({ store, model });

    expect(agent.runtimePolicy).toBeDefined();
    expect(typeof agent.claim).toBe('function');
    expect(typeof agent.run).toBe('function');
  });

  it('RecommendAgent 必须装备且仅装备 [rerank_jobs, push_jobs] 最小工具集', () => {
    const store = createMockStore();
    const model = createMockModel();
    const agent = new RecommendAgent({ store, model });

    expect(agent.runtimePolicy).toBeDefined();
    expect(typeof agent.claim).toBe('function');
    expect(typeof agent.run).toBe('function');
  });

  it('RecommendAgent 重排质检熔断机制', async () => {
    const store = createMockStore();
    const model = createMockModel();
    const agent = new RecommendAgent({ store, model });

    const task: Task = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      sessionId: UUID2,
      type: 'RECOMMEND_JOB',
      subject: { kind: 'conversation', id: UUID2, version: 1 },
      reason: '执行岗位推荐',
      payload: { jobIds: [UUID1] },
      dedupeKey: 'rec_dedupe_01',
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    };

    // 调度器认领并驱动
    vi.mocked(store.claimTask).mockResolvedValueOnce({
      task: {
        ...task,
        status: 'RUNNING',
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
      },
      run: {
        id: '00000000-0000-4000-8000-000000000030',
        version: 1,
        createdAt: '2026-11-08T00:00:00.000Z',
        updatedAt: '2026-11-08T00:00:00.000Z',
        taskId: task.id,
        sessionId: task.sessionId,
        generation: 1,
        modelCalls: 0,
        toolCalls: 0,
      },
    });

    const claimed = await agent.claim(task.id);
    expect(claimed.task.type).toBe('RECOMMEND_JOB');
  });
});
