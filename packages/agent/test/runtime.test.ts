import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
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
  runtimePolicy,
} from '@paochi/contracts';
import { AgentRuntime, SearchAgent } from '../src/runtime.js';
import { ToolRegistry } from '../src/tools.js';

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
      renewLease: async () => {},
      getTask: async () => currentTask,
      getRun: async () => createdRun,
      getLatestRun: async () => createdRun,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      getToolExecution: async () => undefined,
      saveToolExecution: async () => {},
      commitTask: async () => {},
    };

    const dummyModel = { callModel: async () => ({}) } as unknown as ModelPort;
    const runtime = new AgentRuntime({ store: storeStub, model: dummyModel });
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

  // TC-02: 先写检查点再执行工具 (WAL 不变量保证)
  it('TC-02: run 收到大模型工具调用指令时，即便工具执行崩溃，检查点已先期安全落盘', async () => {
    const task = createTaskFixture({ status: 'RUNNING', generation: 2 });
    const run = createRunFixture(task.id, { generation: 2, status: 'RUNNING' });

    let savedCheckpoint: Checkpoint | undefined;

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      renewLease: async () => {},
      getTask: async () => task,
      getRun: async () => run,
      getLatestRun: async () => run,
      saveCheckpoint: async (cp) => {
        savedCheckpoint = cp;
      },
      getLatestCheckpoint: async () => savedCheckpoint,
      getToolExecution: async () => undefined,
      saveToolExecution: async () => {},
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

    // 模拟工具执行发生异常崩溃，验证在此之前 Checkpoint 已被持久化 (WAL 原则)
    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'search_job' }],
      execute: async () => {
        throw new Error('TOOL_CRASHED_MID_EXECUTION');
      },
      registryTool: () => {},
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    await expect(runtime.run(run.id)).rejects.toThrow('TOOL_CRASHED_MID_EXECUTION');

    // 核心不变量断言：崩溃发生前，TOOLS 阶段及 pendingCalls 检查点已先期落盘安全受保护
    expect(savedCheckpoint?.phase).toBe('TOOLS');
    expect(savedCheckpoint?.pendingCalls).toEqual([
      {
        id: 'call-search-1',
        name: 'search_job',
        input: { keyword: '工程师' },
      },
    ]);
  });

  // TC-03: 工具执行回执幂等重放 (基于存储接口幂等查验)
  it('TC-03: run 执行工具前查验已存在回执，命中时复用结果且不重复调用底层工具', async () => {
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
      renewLease: async () => {},
      getTask: async () => task,
      getRun: async () => run,
      getLatestRun: async () => run,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => checkpoint,
      getToolExecution: async (taskId, callId) => {
        if (taskId === task.id && callId === existingReceipt.callId) {
          return existingReceipt;
        }
        return undefined;
      },
      saveToolExecution: async () => {},
      commitTask: async () => {},
    };

    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'search_job' }],
      execute: async () => {
        toolExecuted = true;
        return { count: 1 };
      },
      registryTool: () => {},
    };

    const modelStub: ModelPort = {
      callModel: async () => ({ text: '回执复用完成' }),
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    await runtime.run(run.id);

    // 核心断言：命中已存回执，底层工具执行器绝不被重复调用
    expect(toolExecuted).toBe(false);
  });

  // TC-04: 等待输入状态一致性提交 (AC-RUNTIME-04: 四项同事务提交)
  it('TC-04: run 遇到人机交互阻断时，在单事务内原子提交四项：checkpoint + taskStatus + runStatus + releaseLease', async () => {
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
      renewLease: async () => {},
      getTask: async () => task,
      getRun: async () => run,
      getLatestRun: async () => run,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => committedCheckpoint,
      getToolExecution: async () => undefined,
      saveToolExecution: async () => {},
      commitTask: async (_taskId, _runId, status, options) => {
        // 四项同事务原子提交：在 commitTask 单一数据库事务内同时持久化
        committedStatus = status;
        committedCheckpoint = options?.checkpoint;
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
      registryTool: () => {},
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    const output = await runtime.run(run.id);

    // 核心断言：四项在同一个 commitTask 事务调用内原子完成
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
      renewLease: async () => {},
      getTask: async () => task,
      getRun: async () => run,
      getLatestRun: async () => run,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => doneCheckpoint,
      getToolExecution: async () => undefined,
      saveToolExecution: async () => {},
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
      renewLease: async () => {},
      getTask: async () => storeTask,
      getRun: async () => staleRun,
      getLatestRun: async () => staleRun,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      getToolExecution: async () => undefined,
      saveToolExecution: async () => {},
      commitTask: async (_taskId, _runId, _status, options) => {
        if (options?.expectedGeneration !== undefined && options.expectedGeneration < storeTask.generation) {
          throw new Error('CONCURRENT_GENERATION_CONFLICT');
        }
      },
    };

    const modelStub: ModelPort = {
      callModel: async () => ({ text: '任务执行完毕' }),
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
    });

    await expect(runtime.run(staleRun.id)).rejects.toThrow('CONCURRENT_GENERATION_CONFLICT');
  });

  // TC-07: 预算耗尽重排退出 (AC-RUNTIME-08 边界值测试)
  it('TC-07: 边界值测试：按 runtimePolicy 预算上限推进，超限一次立刻熔断置回 QUEUED 并释放租约', async () => {
    let modelCallCount = 0;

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

    let finalTaskStatus: Task['status'] | undefined;
    let finalLeaseUntil: string | undefined = task.leaseUntil;

    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      renewLease: async () => {},
      getTask: async () => task,
      getRun: async () => run,
      getLatestRun: async () => run,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      getToolExecution: async () => undefined,
      saveToolExecution: async () => {},
      commitTask: async (_taskId, _runId, status) => {
        finalTaskStatus = status;
        if (status === 'QUEUED') {
          finalLeaseUntil = undefined;
        }
      },
    };

    // 每次模型调用均发起新的工具探索，驱动执行循环持续推进
    const modelStub: ModelPort = {
      callModel: async () => {
        modelCallCount++;
        return {
          tool_calls: [
            {
              id: `call-step-${modelCallCount}`,
              name: 'search_job',
              arguments: JSON.stringify({ step: modelCallCount }),
            },
          ],
        };
      },
    };

    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'search_job' }],
      execute: async () => ({ count: 1 }),
      registryTool: () => {},
    };

    const runtime = new AgentRuntime({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    const result = await runtime.run(run.id);

    expect(AgentRuntime.runtimePolicy.maxModelCalls).toBe(5);
    expect(runtime.runtimePolicy.maxToolCalls).toBe(8);
    expect(modelCallCount).toBe(AgentRuntime.runtimePolicy.maxModelCalls);
    // 2. 超限立刻熔断：Task 状态原子置回 QUEUED，租约彻底清空释放
    expect(finalTaskStatus).toBe('QUEUED');
    expect(finalLeaseUntil).toBeUndefined();
    // 3. 本次 Run 执行轨迹标记为 INTERRUPTED (中断重排)
    expect(result.status).toBe('INTERRUPTED');
  });

  it('TC-08: 能够在实例化 AgentRuntime 时按需覆盖 runtimePolicy 配额', () => {
    const dummyStore: any = {};
    const dummyModel: any = { callModel: async () => ({}) };

    const runtime = new AgentRuntime({
      store: dummyStore,
      model: dummyModel,
      runtimePolicy: { maxModelCalls: 10, defaultLeaseMs: 60_000 },
    });
    expect(runtime.runtimePolicy.maxModelCalls).toBe(10);
    expect(runtime.runtimePolicy.defaultLeaseMs).toBe(60_000);
    expect(runtime.runtimePolicy.maxToolCalls).toBe(8);
  });

  it('TC-SEARCH-01: 架构分层守卫：Agent 核心模块源码严禁反向依赖 infrastructure 外设实现', () => {
    const runtimeSource = readFileSync(resolve(__dirname, '../src/runtime.ts'), 'utf-8');
    const toolsSource = readFileSync(resolve(__dirname, '../src/tools.ts'), 'utf-8');
    const contextSource = readFileSync(resolve(__dirname, '../src/context.ts'), 'utf-8');

    // 严禁包含对 infrastructure 的深层跨包相对路径引用
    expect(runtimeSource).not.toMatch(/from\s+['"][^'"]*infrastructure/);
    expect(toolsSource).not.toMatch(/from\s+['"][^'"]*infrastructure/);
    expect(contextSource).not.toMatch(/from\s+['"][^'"]*infrastructure/);
  });

  it('TC-SEARCH-02: 纯依赖注入规范：SearchAgent 必须直接消费注入的 ToolRegistry，禁止在内部反射反查或篡改外部工具', () => {
    const tools = new ToolRegistry();
    const customTool = {
      name: 'custom_inspect',
      description: '检查页面信息',
      input: z.object({ url: z.string() }),
      output: z.object({ ok: z.boolean() }),
      write: false,
      execute: async () => ({ ok: true }),
    };
    tools.registryTool(customTool);

    const initialDefs = tools.getDefinitions();
    expect(initialDefs.length).toBe(1);

    const dummyStore: any = {};
    const dummyModel: any = { callModel: async () => ({}) };

    // 实例化 SearchAgent
    const agent = new SearchAgent({
      store: dummyStore,
      model: dummyModel,
      tools,
    });

    expect(agent).toBeInstanceOf(SearchAgent);
    expect(agent).toBeInstanceOf(AgentRuntime);
    // 验证 SearchAgent 没有背着外部偷偷向 tools 插入未声明的工具，保持入参工具无副作用
    expect(tools.getDefinitions().length).toBe(1);
    expect((tools.getDefinitions()[0] as any).function.name).toBe('custom_inspect');
  });

  it('TC-SEARCH-03: 终态判定：当且仅当模型产出 exportJobs 成功回执且包含有效条数时判定达成', async () => {
    const task = createTaskFixture();
    const run = createRunFixture(task.id);
    const callId = 'call-export-1';

    let savedStatus: Task['status'] | undefined;
    const storeStub: RuntimeStorePort = {
      claimTask: async () => ({ task, run }),
      renewLease: async () => {},
      getTask: async () => ({ ...task, status: 'RUNNING' }),
      getRun: async () => ({ ...run, status: 'RUNNING' }),
      getLatestRun: async () => run,
      saveCheckpoint: async () => {},
      getLatestCheckpoint: async () => undefined,
      getToolExecution: async (taskId, cId) => {
        if (taskId === task.id && cId === callId) {
          return toolExecutionSchema.parse({
            id: crypto.randomUUID(),
            version: 1,
            createdAt: at,
            updatedAt: at,
            taskId: task.id,
            callId,
            name: 'exportJobs',
            inputHash: 'dummy-hash',
            result: {
              status: 'SUCCESS',
              filePath: '/dev_result/vivo.csv',
              fileName: 'vivo.csv',
              format: 'csv',
              count: 10,
            },
          });
        }
        return undefined;
      },
      saveToolExecution: async () => {},
      commitTask: async (_tId, _rId, status) => {
        savedStatus = status;
      },
    };

    const modelStub: any = {
      callModel: async () => ({
        tool_calls: [{ id: callId, name: 'exportJobs', arguments: '{}' }],
      }),
    };

    const toolsStub: ToolRegistryPort = {
      getDefinitions: () => [{ name: 'exportJobs' }],
      execute: async () => ({
        status: 'SUCCESS',
        filePath: '/dev_result/vivo.csv',
        fileName: 'vivo.csv',
        format: 'csv',
        count: 10,
      }),
      registryTool: () => {},
    };

    const agent = new SearchAgent({
      store: storeStub,
      model: modelStub,
      tools: toolsStub,
    });

    const result = await agent.run(run.id);
    expect(result.status).toBe('SUCCEEDED');
    expect(savedStatus).toBe('SUCCEEDED');
  });
});
