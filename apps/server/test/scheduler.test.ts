import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Task,
  type ModelPort,
  SYSTEM_BACKGROUND_SESSION_ID,
} from '@paochi/contracts';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { BackgroundScheduler, MainScheduler } from '../src/scheduler.js';

describe('双调度器与级联编排验收测试 (AC-SERVER-02 ~ AC-SERVER-05)', () => {
  let directory: string;
  let dbPath: string;
  let store: SqliteStore;
  let sql: DatabaseSync;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-sched-test-'));
    dbPath = join(directory, 'app.sqlite');
    store = new SqliteStore(dbPath);
    sql = new DatabaseSync(dbPath);
  });

  afterEach(() => {
    sql?.close();
    store?.close();
    rmSync(directory, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('BackgroundScheduler: 空闲 60s 必须自动生成默认 SEARCH_JOB 并推入后台队列 (AC-SERVER-03)', async () => {
    vi.useFakeTimers();
    const mockModel: ModelPort = {
      callModel: vi.fn().mockResolvedValue({ text: '完成', tool_calls: [] }),
    };

    const scheduler = new BackgroundScheduler({
      store,
      model: mockModel,
      idleTimeoutMs: 60_000,
    });

    // 启动调度器轮询
    scheduler.start();

    // 此时队列为空，推进 60s
    await vi.advanceTimersByTimeAsync(60_000);

    // 查验后台队列中是否已生成 SEARCH_JOB
    const claimed = await store.claimNextTask(['SEARCH_JOB'], 1000);
    expect(claimed).toBeDefined();
    expect(claimed?.task.type).toBe('SEARCH_JOB');
    expect(claimed?.task.sessionId).toBe(SYSTEM_BACKGROUND_SESSION_ID);

    scheduler.stop();
    vi.useRealTimers();
  });

  it('BackgroundScheduler: SEARCH_JOB 成功后必须级联触发 RECOMMEND_JOB 任务 (AC-SERVER-04)', async () => {
    const mockModel: ModelPort = {
      callModel: vi.fn().mockResolvedValue({ text: '完成', tool_calls: [] }),
    };

    const scheduler = new BackgroundScheduler({
      store,
      model: mockModel,
      idleTimeoutMs: 60_000,
      createSearchAgent: (deps) => ({
        run: async (runId: string) => {
          // 模拟成功完成任务
          const latestRun = await store.getRun(runId);
          const taskId = latestRun!.taskId;
          await deps.store.commitTask(taskId, runId, 'SUCCEEDED');
          const latestTask = await store.getTask(taskId);
          return { status: 'SUCCEEDED', run: latestRun!, task: latestTask! };
        },
      } as any),
    });

    // 手动推入一个 SEARCH_JOB
    const searchTask = await store.createTask({
      sessionId: SYSTEM_BACKGROUND_SESSION_ID,
      type: 'SEARCH_JOB',
      reason: '采集腾讯最新岗位',
      payload: { company: '腾讯' },
      dedupeKey: 'search_tencent_cascade_01',
    });

    // 调度单步处理
    await scheduler.step();

    // 查验 SEARCH_JOB 已终态达成
    const finishedSearch = await store.getTask(searchTask.id);
    expect(finishedSearch?.status).toBe('SUCCEEDED');

    // 查验是否级联创建了 RECOMMEND_JOB
    const nextTask = await store.claimNextTask(['RECOMMEND_JOB'], 1000);
    expect(nextTask).toBeDefined();
    expect(nextTask?.task.type).toBe('RECOMMEND_JOB');
    expect(nextTask?.task.payload.company).toBe('腾讯');

    scheduler.stop();
  });

  it('MainScheduler: 仅认领并执行 MAIN 类型任务 (AC-SERVER-02)', async () => {
    const mockModel: ModelPort = {
      callModel: vi.fn().mockResolvedValue({
        tool_calls: [
          {
            id: 'call_create_subtask',
            name: 'create_task',
            arguments: JSON.stringify({
              type: 'SEARCH_JOB',
              reason: '用户要求抓取阿里前端岗位',
              payload: { company: '阿里巴巴' },
            }),
          },
        ],
      }),
    };

    const scheduler = new MainScheduler({
      store,
      model: mockModel,
    });

    // 注入 MAIN 任务
    const mainTask = await store.createTask({
      sessionId: '00000000-0000-4000-8000-000000000100',
      type: 'MAIN',
      reason: '帮我看看阿里有什么前端岗位',
      payload: {},
      dedupeKey: 'main_task_ali_01',
    });

    await scheduler.step();

    const finishedMain = await store.getTask(mainTask.id);
    expect(finishedMain?.status).toBe('SUCCEEDED');

    // 验证由 MainAgent 工具派发出的 SEARCH_JOB 任务已在队列就绪
    const bgTask = await store.claimNextTask(['SEARCH_JOB'], 1000);
    expect(bgTask).toBeDefined();
    expect(bgTask?.task.type).toBe('SEARCH_JOB');
    expect(bgTask?.task.payload.company).toBe('阿里巴巴');

    scheduler.stop();
  });
});
