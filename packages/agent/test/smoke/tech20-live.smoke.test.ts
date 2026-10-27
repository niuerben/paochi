import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Checkpoint, Run, RuntimeStorePort, Task, ToolExecution } from '@paochi/contracts';
import { ModelPort } from '../../../infrastructure/src/model.js';
// 严格遵守规范：测试超前于源码与依赖容缺原则，SearchAgent 必须由 runtime.ts 实现并导出
import { SearchAgent } from '../../src/runtime.js';

/**
 * 测试专用的内存状态仓储实现 (InMemoryRuntimeStore)
 * 遵循依赖注入原则：由测试端提供符合 RuntimeStorePort 契约的测试桩，绝不侵入污染生产源码。
 */
class InMemoryRuntimeStore implements RuntimeStorePort {
  private tasks = new Map<string, Task>();
  private runs = new Map<string, Run>();
  private checkpoints = new Map<string, Checkpoint>();
  private toolExecutions = new Map<string, ToolExecution>();

  seedTask(task: Task): void {
    this.tasks.set(task.id, task);
  }

  async claimTask(taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }> {
    let task = this.tasks.get(taskId);
    const now = new Date().toISOString();
    if (!task) {
      task = {
        id: taskId,
        sessionId: crypto.randomUUID(),
        subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
        reason: '20 家科技公司实习招聘搜索与导出',
        payload: {},
        dedupeKey: `dedupe-${taskId}`,
        status: 'QUEUED',
        generation: 0,
        attempts: 0,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.tasks.set(taskId, task);
    }

    const nextGeneration = (task.generation ?? 0) + 1;
    const run: Run = {
      id: crypto.randomUUID(),
      version: 1,
      createdAt: now,
      updatedAt: now,
      taskId: task.id,
      sessionId: task.sessionId,
      generation: nextGeneration,
      status: 'RUNNING',
      modelCalls: 0,
      toolCalls: 0,
    };

    const updatedTask: Task = {
      ...task,
      status: 'RUNNING',
      generation: nextGeneration,
      attempts: (task.attempts ?? 0) + 1,
      leaseUntil: new Date(Date.now() + leaseDurationMs).toISOString(),
      lastRunId: run.id,
      version: task.version + 1,
      updatedAt: now,
    };

    this.tasks.set(taskId, updatedTask);
    this.runs.set(run.id, run);
    return { task: updatedTask, run };
  }

  async renewLease(taskId: string, _runId: string, leaseDurationMs: number): Promise<void> {
    const task = this.tasks.get(taskId);
    if (task) {
      task.leaseUntil = new Date(Date.now() + leaseDurationMs).toISOString();
      task.updatedAt = new Date().toISOString();
    }
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    return this.tasks.get(taskId);
  }

  async getRun(runId: string): Promise<Run | undefined> {
    return this.runs.get(runId);
  }

  async getLatestRun(taskId: string): Promise<Run | undefined> {
    const runs = Array.from(this.runs.values()).filter((r) => r.taskId === taskId);
    return runs[runs.length - 1];
  }

  async saveCheckpoint(checkpoint: Checkpoint): Promise<void> {
    this.checkpoints.set(checkpoint.taskId, checkpoint);
  }

  async getLatestCheckpoint(taskId: string): Promise<Checkpoint | undefined> {
    return this.checkpoints.get(taskId);
  }

  async saveToolExecution(execution: ToolExecution): Promise<void> {
    const key = `${execution.taskId}:${execution.callId}`;
    this.toolExecutions.set(key, execution);
  }

  async getToolExecution(taskId: string, callId: string): Promise<ToolExecution | undefined> {
    return this.toolExecutions.get(`${taskId}:${callId}`);
  }

  async commitTask(
    taskId: string,
    runId: string,
    status: Task['status'],
    options: {
      checkpoint: Checkpoint;
      expectedGeneration?: number;
      error?: string;
      runUpdates?: Partial<Run>;
    },
  ): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);

    const now = new Date().toISOString();
    const updatedTask: Task = {
      ...task,
      status,
      error: options.error,
      leaseUntil: undefined,
      version: task.version + 1,
      updatedAt: now,
    };
    this.tasks.set(taskId, updatedTask);

    const run = this.runs.get(runId);
    if (run) {
      const updatedRun: Run = {
        ...run,
        status: status === 'QUEUED' ? 'INTERRUPTED' : status,
        error: options.error,
        finishedAt: now,
        ...options.runUpdates,
      };
      this.runs.set(runId, updatedRun);
    }

    this.checkpoints.set(taskId, options.checkpoint);
  }
}

describe('SearchAgent: 20 家科技公司实习招聘多源检索与独立表格导出实弹冒烟测试', () => {
  const defaultDevResultDir = resolve(import.meta.dirname, 'dev_result');

  it(
    'SMOKE-AGENT-TECH20-01: 驱动 Agent 利用 webSearch 发现 20 家科技公司招聘网站并为每家公司分别导出 CSV',
    async () => {
      // 1. 获取并断言真实大模型配置环境（一律使用 TEST_MODEL_* 前缀）
      const apiKey = (process.env.TEST_MODEL_API_KEY || '').trim();
      const baseURL = process.env.TEST_MODEL_BASE_URL || 'https://api.deepseek.com';
      const modelName = process.env.TEST_MODEL_NAME || 'deepseek-chat';
      const protocol = (process.env.TEST_MODEL_PROTOCOL || 'Response') as
        | 'Response'
        | 'Chat-Completetions'
        | 'Anthropic Messeages';

      expect(
        apiKey,
        '必须在 .env 中配置 TEST_MODEL_API_KEY 才能执行真实大模型实弹冒烟测试',
      ).toBeTruthy();

      // 2. 依赖注入：测试端自建内存 Store 实例
      const store: RuntimeStorePort = new InMemoryRuntimeStore();

      // 3. 编写用户第一次询问 (First Inquiry)，考验 Agent 主动检索各公司官网、抓取岗位并分别导出表格的能力
      const firstInquiry = `请检索 20 家中国大陆科技公司的实习招聘，通过搜索引擎发现各家科技公司的官方招聘网站与校招/实习入口，然后找到对应的实习岗位，并为每家公司分别导出 CSV 表格到 ${defaultDevResultDir}/<公司名>.csv，共交付 20 个独立公司的 CSV 表格。`;

      // 4. 准备初始 Task 实体（遵守 taskSchema）
      const taskId = crypto.randomUUID();
      const now = new Date().toISOString();
      const initialTask: Task = {
        id: taskId,
        version: 1,
        createdAt: now,
        updatedAt: now,
        sessionId: crypto.randomUUID(),
        subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
        reason: '20 家科技公司实习招聘搜索与独立表格导出',
        payload: {
          inquiry: firstInquiry,
          outputDir: defaultDevResultDir,
          targetCompanyCount: 20,
        },
        dedupeKey: `tech20-${taskId}`,
        status: 'QUEUED',
        generation: 0,
        attempts: 0,
      };
      (store as InMemoryRuntimeStore).seedTask(initialTask);

      // 5. 初始化大模型通信端口 (ModelPort)
      const model = new ModelPort({
        protocol,
        base_url: baseURL,
        api_key: apiKey,
        model: modelName,
        timeout: 60000,
      });

      // 6. 实例化被测 SearchAgent（不需要外部依赖注入 tools，由 SearchAgent 内部自行注册工具）
      const agent = new SearchAgent({
        store,
        model,
        runtimePolicy: {
          maxRunDurationMs: 1200000,
          maxModelCalls: 80,
          maxToolCalls: 120,
        },
      });

      console.log(`[Smoke Tech20] 启动 SearchAgent 多源科技公司实习检索任务 (大模型: ${modelName})...`);

      // 8. 严格执行 AgentRuntime 标准生命周期模板 (claim -> run)
      const { run } = await agent.claim(taskId);
      const result = await agent.run(run.id);

      console.log('[Smoke Tech20] 执行返回:', {
        status: result.status,
        error: result.run.error,
        modelCalls: result.run.modelCalls,
        toolCalls: result.run.toolCalls,
        phase: result.checkpoint?.phase,
        messagesCount: result.checkpoint?.messages.length,
      });

      // 9. 验证执行终态
      expect(result.status, 'SearchAgent 执行状态必须达到 SUCCEEDED').toBe('SUCCEEDED');

      // 10. 验证持久化：任务实体达到终态
      const savedTask = await store.getTask(taskId);
      expect(savedTask, '底层 Store 必须能够查询到持久化的 Task 实体').toBeDefined();
      expect(savedTask?.status, '底层 Task 状态必须达到 SUCCEEDED 终态').toBe('SUCCEEDED');

      // 11. 关键断言：只校验存在 20 家公司的 CSV 表格，不校验具体公司名称
      expect(existsSync(defaultDevResultDir), `输出目录 ${defaultDevResultDir} 必须存在`).toBe(true);

      const allCsvFiles = readdirSync(defaultDevResultDir).filter((file) => file.endsWith('.csv'));
      console.log(`[Smoke Tech20] 检测到 ${defaultDevResultDir} 中的 CSV 产物列表 (共 ${allCsvFiles.length} 个):`, allCsvFiles);

      expect(
        allCsvFiles.length,
        `必须存在至少 20 家公司的岗位导出 CSV 表格（实际检测到 ${allCsvFiles.length} 个）`,
      ).toBeGreaterThanOrEqual(20);

      // 12. 验证每一个导出的 CSV 文件必须为合法非空且具备表头和至少 1 行数据
      for (const file of allCsvFiles) {
        const fullPath = resolve(defaultDevResultDir, file);
        const fileStats = statSync(fullPath);
        expect(fileStats.size, `${file} 大小必须大于 0 字节`).toBeGreaterThan(0);

        const content = readFileSync(fullPath, 'utf-8');
        const lines = content.trim().split(/\r?\n/).filter((line) => line.trim().length > 0);
        expect(lines.length, `${file} 必须至少包含表头与 1 行以上真实岗位数据`).toBeGreaterThanOrEqual(2);
      }
    },
    1200000, // 给多轮搜索、网页访问及批量落盘留出充裕时间（20分钟）
  );
});
