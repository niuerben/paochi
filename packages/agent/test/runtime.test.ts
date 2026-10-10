import { describe, expect, it } from 'vitest';
import {
  type Task,
  type Run,
  type Checkpoint,
  type Session,
  type RuntimeStorePort,
  type ModelPort,
  type ToolRegistryPort,
  taskSchema,
  sessionSchema,
  runSchema,
  checkpointSchema,
  toolExecutionSchema,
} from '@paochi/contracts';
import { AgentRuntime } from '../src/runtime.js';

describe('AgentRuntime: 运行时执行中枢测试集', () => {
  const at = '2026-10-09T12:00:00Z';
  const meta = () => ({
    id: crypto.randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
  });

  const baseSession: Session = sessionSchema.parse({
    ...meta(),
    title: '求职主会话',
    subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
    summary: '这是会话背景摘要',
    summaryThrough: 0,
  });

  const createTaskFixture = (overrides?: Partial<Task>): Task => {
    return taskSchema.parse({
      ...meta(),
      sessionId: baseSession.id,
      workflow: 'scan-opportunities',
      subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
      reason: '岗位机会评估',
      payload: {},
      dedupeKey: `task-test-dedupe-${crypto.randomUUID()}`,
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
      ...overrides,
    });
  };

  const createRunFixture = (taskId: string, overrides?: Partial<Run>): Run => {
    return runSchema.parse({
      ...meta(),
      taskId,
      sessionId: baseSession.id,
      generation: 1,
      status: 'RUNNING',
      modelCalls: 0,
      toolCalls: 0,
      ...overrides,
    });
  };

  const createCheckpointFixture = (
    taskId: string,
    runId: string,
    overrides?: Partial<Checkpoint>,
  ): Checkpoint => {
    return checkpointSchema.parse({
      ...meta(),
      taskId,
      runId,
      messages: [],
      context: '{"summary":"test"}',
      profileVersion: 1,
      phase: 'MODEL',
      modelCalls: 1,
      toolCalls: 0,
      pendingCalls: [],
      ...overrides,
    });
  };

  // TC-01: 原子认领与创建 Run (AC-RUNTIME-01)
  it('TC-01: claim 原子认领任务，创建对应 Run，递增 generation 并锁定 30 秒租约', async () => {
    const queuedTask = createTaskFixture({
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    });

    let currentTask: Task = { ...queuedTask };
    let createdRun: Run | undefined = undefined;

    const storeStub: RuntimeStorePort = {
      claimTask: async (taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }> => {
        if (currentTask.id !== taskId || currentTask.status !== 'QUEUED') {
          throw new Error('TASK_NOT_CLAIMABLE');
        }
        const nowMs = Date.parse(at);
        const leaseUntil = new Date(nowMs + leaseDurationMs).toISOString();
        const nextGeneration = currentTask.generation + 1;

        const run: Run = runSchema.parse({
          ...meta(),
          taskId: currentTask.id,
          sessionId: currentTask.sessionId,
          generation: nextGeneration,
          status: 'RUNNING',
          modelCalls: 0,
          toolCalls: 0,
        });

        const updatedTask: Task = taskSchema.parse({
          ...currentTask,
          status: 'RUNNING',
          generation: nextGeneration,
          attempts: currentTask.attempts + 1,
          leaseUntil,
          lastRunId: run.id,
          version: currentTask.version + 1,
          updatedAt: at,
        });

        currentTask = updatedTask;
        createdRun = run;
        return { task: updatedTask, run };
      },
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      commitTask: async () => {},
    };

    const runtime = new AgentRuntime({ store: storeStub });
    const claimResult = await runtime.claim(queuedTask.id);

    expect(claimResult.task.status).toBe('RUNNING');
    expect(claimResult.run.id).toBeDefined();
    expect(claimResult.run.status).toBe('RUNNING');
    expect(claimResult.run.taskId).toBe(queuedTask.id);
    expect(claimResult.task.generation).toBe(2);
    expect(claimResult.run.generation).toBe(2);
    expect(claimResult.task.lastRunId).toBe(claimResult.run.id);
    expect(claimResult.task.leaseUntil).toBeDefined();
    const leaseTime = Date.parse(claimResult.task.leaseUntil!);
    const startTime = Date.parse(at);
    expect(leaseTime - startTime).toBe(30_000);
  });

  // TC-02: 先写检查点再执行工具 (AC-RUNTIME-03)
  it('TC-02: run 收到大模型工具调用指令时，必须先落盘 Checkpoint(TOOLS, pendingCalls) 再调用工具', async () => {
    const task = createTaskFixture({ status: 'RUNNING', generation: 2 });
    const run = createRunFixture(task.id, { generation: 2, status: 'RUNNING' });

    const callOrder: string[] = [];
    let savedCheckpoint: Checkpoint | undefined;

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      saveCheckpoint: async (cp) => {
        if (cp.phase === 'TOOLS') {
          callOrder.push('SAVE_CHECKPOINT_TOOLS');
        }
        savedCheckpoint = cp;
      },
      getLatestCheckpoint: async () => savedCheckpoint,
      commitTask: async () => {},
    };

    const modelStub: ModelPort = {
      callModel: async () => ({
        tool_calls: [
          {
            id: 'call-search-1',
            name: 'search_job',
            arguments: JSON.stringify({ keyword: '工程师' }),
          },
        ],
      }),
    };

    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'search_job' }],
      execute: async () => {
        callOrder.push('EXECUTE_TOOL');
        return { count: 3 };
      },
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    await runtime.run(run.id);

    // 断言时序：检查点落盘严格先于工具执行 (WAL 预写原则)
    expect(callOrder).toEqual(['SAVE_CHECKPOINT_TOOLS', 'EXECUTE_TOOL']);
    expect(savedCheckpoint?.phase).toBe('TOOLS');
    expect(savedCheckpoint?.pendingCalls).toEqual([
      {
        id: 'call-search-1',
        name: 'search_job',
        input: { keyword: '工程师' },
      },
    ]);
  });

  // TC-03: 工具执行回执幂等重放 (AC-RUNTIME-03)
  it('TC-03: run 执行工具前查验已存在回执，幂等重放而不重复调用工具实现', async () => {
    const task = createTaskFixture({ status: 'RUNNING', generation: 2 });
    const run = createRunFixture(task.id, { generation: 2, status: 'RUNNING' });

    const checkpoint = createCheckpointFixture(task.id, run.id, {
      phase: 'TOOLS',
      pendingCalls: [
        {
          id: 'call-search-1',
          name: 'search_job',
          input: { keyword: '工程师' },
        },
      ],
    });

    const existingReceipt = toolExecutionSchema.parse({
      ...meta(),
      taskId: task.id,
      callId: 'call-search-1',
      name: 'search_job',
      inputHash: 'hash-abc-123',
      result: { count: 5, cached: true },
    });

    let toolExecuted = false;

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => checkpoint,
      commitTask: async () => {},
    };

    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'search_job' }],
      execute: async (call) => {
        if (call.id === existingReceipt.callId) {
          return existingReceipt.result;
        }
        toolExecuted = true;
        return { count: 1 };
      },
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      tools: toolsStub,
    });

    const result = await runtime.run(run.id);

    expect(toolExecuted).toBe(false);
    expect(result.status).toBe('SUCCEEDED');
  });

  // TC-04: 等待输入状态一致性提交 (AC-RUNTIME-04)
  it('TC-04: run 遇到人机交互阻断时，原子提交 WAITING_INPUT 状态并释放租约', async () => {
    const task = createTaskFixture({
      status: 'RUNNING',
      generation: 2,
      leaseUntil: new Date(Date.parse(at) + 30_000).toISOString(),
    });
    const run = createRunFixture(task.id, { generation: 2, status: 'RUNNING' });

    let committedStatus: Task['status'] | undefined;
    let committedCheckpoint: Checkpoint | undefined;

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      saveCheckpoint: async (cp) => {
        committedCheckpoint = cp;
      },
      getLatestCheckpoint: async () => committedCheckpoint,
      commitTask: async (_taskId, _runId, status) => {
        committedStatus = status;
        task.status = status;
        task.leaseUntil = undefined;
      },
    };

    const modelStub: ModelPort = {
      callModel: async () => ({
        tool_calls: [
          {
            id: 'call-interaction-1',
            name: 'present_interaction',
            arguments: JSON.stringify({ formType: 'CONFIRM_SALARY' }),
          },
        ],
      }),
    };

    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'present_interaction' }],
      execute: async () => ({ suspended: true, phase: 'WAITING_INPUT' }),
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    const output = await runtime.run(run.id);

    expect(output.status).toBe('WAITING_INPUT');
    expect(committedStatus).toBe('WAITING_INPUT');
    expect(committedCheckpoint?.phase).toBe('WAITING_INPUT');
    expect(task.leaseUntil).toBeUndefined();
  });

  // TC-05: 按 Checkpoint 阶段精准恢复 (AC-RUNTIME-06)
  it('TC-05: resume 按 Checkpoint 阶段恢复时，若处于 DONE 阶段仅校验终态，严禁再调用大模型', async () => {
    const task = createTaskFixture({
      status: 'RUNNING',
      generation: 2,
    });
    const run = createRunFixture(task.id, { generation: 2, status: 'RUNNING' });

    const doneCheckpoint = createCheckpointFixture(task.id, run.id, {
      phase: 'DONE',
    });

    let modelCalled = false;

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => doneCheckpoint,
      commitTask: async (_taskId, _runId, status) => {
        task.status = status;
      },
    };

    const modelStub: ModelPort = {
      callModel: async () => {
        modelCalled = true;
        return { text: '不应调用模型' };
      },
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
    });

    const resumeResult = await runtime.resume(task.id);

    expect(modelCalled).toBe(false);
    expect(resumeResult.task.status).toBe('SUCCEEDED');
  });

  // TC-06: 代次并发写屏障 (AC-RUNTIME-07)
  it('TC-06: run 遇到代次冲突（generation 滞后写屏障）时，阻断写入并抛出版本冲突保护', async () => {
    const storeTask = createTaskFixture({
      status: 'RUNNING',
      generation: 3,
    });

    const staleRun = createRunFixture(storeTask.id, {
      generation: 2,
      status: 'RUNNING',
    });

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task: storeTask, run: staleRun }),
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      commitTask: async (_taskId, _runId, _status) => {
        if (staleRun.generation < storeTask.generation) {
          throw new Error('CONCURRENT_GENERATION_CONFLICT');
        }
      },
    };

    const runtime = new AgentRuntime({
      store: storeStub,
    });

    await expect(runtime.run(staleRun.id)).rejects.toThrow('CONCURRENT_GENERATION_CONFLICT');
  });

  // TC-07: 预算耗尽重排退出 (AC-RUNTIME-08 边界值测试)
  it('TC-07: 边界值测试：预算上限内正常推进(刚好没事)，超限一次立刻熔断置回 QUEUED(出事了)', async () => {
    const BUDGET_LIMIT = 2; // 设定预算硬上限为 2 轮
    let modelCallCount = 0;
    const taskStatusSnapshots: Array<{ step: number; status: Task['status']; hasLease: boolean }> = [];

    const task = createTaskFixture({
      status: 'RUNNING',
      generation: 2,
      attempts: 1,
      leaseUntil: new Date(Date.parse(at) + 30_000).toISOString(),
    });
    const run = createRunFixture(task.id, {
      generation: 2,
      status: 'RUNNING',
      modelCalls: 0,
    });

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      commitTask: async (_taskId, _runId, status) => {
        task.status = status;
        if (status === 'QUEUED') {
          task.leaseUntil = undefined;
        }
      },
    };

    const modelStub: ModelPort = {
      callModel: async () => {
        modelCallCount++;
        // 记录每次调用发生时系统的现场状态
        taskStatusSnapshots.push({
          step: modelCallCount,
          status: task.status,
          hasLease: task.leaseUntil !== undefined,
        });
        return { text: `思考中第 ${modelCallCount} 步` };
      },
    };

    // 显式传入边界值配置：maxModelCalls = BUDGET_LIMIT (2)
    const runtime = new AgentRuntime(
      { store: storeStub, model: modelStub },
      { maxModelCalls: BUDGET_LIMIT },
    );

    const result = await runtime.run(run.id);

    // 【断言 1：边界值内刚好没事】
    // 在达到第 2 轮上限前，系统正常推进，任务始终是 RUNNING，租约完好锁定
    expect(taskStatusSnapshots.length).toBe(BUDGET_LIMIT);
    expect(taskStatusSnapshots[0]).toEqual({ step: 1, status: 'RUNNING', hasLease: true });
    expect(taskStatusSnapshots[1]).toEqual({ step: 2, status: 'RUNNING', hasLease: true });

    // 【断言 2：再多一步超限立刻出事】
    // 试图超限进入第 3 轮时立刻熔断：
    // (1) 绝不允许发生第 3 次模型调用 (卡死在 2)
    expect(modelCallCount).toBe(BUDGET_LIMIT);
    // (2) 任务安全置回待办队列 QUEUED
    expect(task.status).toBe('QUEUED');
    // (3) 租约被强制释放
    expect(task.leaseUntil).toBeUndefined();
    // (4) 单次 Run 状态标记为 INTERRUPTED，严禁标记为 SUCCEEDED
    expect(result.status).toBe('INTERRUPTED');
  });
});
