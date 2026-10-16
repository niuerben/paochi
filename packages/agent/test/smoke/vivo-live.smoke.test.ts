import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Checkpoint, Run, RuntimeStorePort, Task, ToolExecution } from '@paochi/contracts';
import { browserToolSpecs, exportJobsInputSchema, exportJobsOutputSchema } from '@paochi/contracts';
import { ModelPort } from '../../../infrastructure/src/model.js';
import { getJobPage, exportJobs } from '../../../infrastructure/src/browser.js';
import { ToolRegistry } from '../../src/tools.js';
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
        reason: 'vivo 校招探索',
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

  async getToolExecution(taskId: string, callId: string): Promise<ToolExecution | undefined> {
    return this.toolExecutions.get(`${taskId}:${callId}`);
  }

  async saveToolExecution(execution: ToolExecution): Promise<void> {
    this.toolExecutions.set(`${execution.taskId}:${execution.callId}`, execution);
  }

  async commitTask(
    taskId: string,
    runId: string,
    status: Task['status'],
    options?: {
      checkpoint?: Checkpoint;
      expectedGeneration?: number;
      error?: string;
      runUpdates?: Partial<Pick<Run, 'modelCalls' | 'toolCalls' | 'finishedAt' | 'error'>>;
    },
  ): Promise<void> {
    const task = this.tasks.get(taskId);
    const run = this.runs.get(runId);
    const now = new Date().toISOString();
    if (task) {
      task.status = status;
      task.leaseUntil = undefined;
      task.updatedAt = now;
      if (options?.error) task.error = options.error;
    }
    if (run) {
      run.status = status === 'QUEUED' ? 'INTERRUPTED' : (status as Run['status']);
      run.finishedAt = now;
      run.updatedAt = now;
      if (options?.runUpdates) {
        Object.assign(run, options.runUpdates);
      }
    }
    if (options?.checkpoint) {
      this.checkpoints.set(taskId, options.checkpoint);
    }
  }
}

describe('SearchAgent: vivo 校招真实大模型端到端搜索与导出实弹冒烟测试', () => {
  const defaultDevResultDir = resolve(__dirname, 'dev_result');
  const targetCsvPath = resolve(defaultDevResultDir, 'vivo.csv');

  it(
    'SMOKE-AGENT-VIVO-01: 驱动真实大模型与 Playwright 探索 vivo 校招主页并成功导出 vivo.csv',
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

      // 3. 编写严谨明确的系统提示词 (System Prompt) 与第一次询问 (First Inquiry)
      const systemPrompt = `你是一个自动化求职智能体。
你的职责是使用浏览器工具获取真实招聘页面中的岗位信息，并将其导出为 CSV 文件。
请务必遵循以下规则：
1. 严禁凭空捏造数据，所有职位必须从真实页面快照（getJobPage）中解析获取；
2. 遵循“进入首页 -> 寻找校园招聘入口 -> 翻页抓取岗位列表 -> 导出数据”的闭环流程；
3. 数据提取完毕后，必须将结果写入指定的 CSV 文件中。`;

      const firstInquiry = `请从 vivo 校园招聘官网首页（https://hr-campus.vivo.com/）开始查找，检索校园招聘职位列表，提取岗位名称、工作地点、招聘类别及投递链接，并导出至 ${targetCsvPath}。`;

      // 4. 准备初始 Task 实体（遵守 taskSchema，绝不私造不存在字段）
      const taskId = crypto.randomUUID();
      const now = new Date().toISOString();
      const initialTask: Task = {
        id: taskId,
        version: 1,
        createdAt: now,
        updatedAt: now,
        sessionId: crypto.randomUUID(),
        subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
        reason: 'vivo 校招检索与导出',
        payload: {
          systemPrompt,
          inquiry: firstInquiry,
          targetUrl: 'https://hr-campus.vivo.com/',
          outputFile: targetCsvPath,
        },
        dedupeKey: `vivo-${taskId}`,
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

      // 6. 初始化并装配工具调度网关 (ToolRegistryPort)
      const tools = new ToolRegistry();
      tools.registryTool({
        name: 'getJobPage',
        ...browserToolSpecs.getJobPage,
        execute: async (input) => getJobPage(browserToolSpecs.getJobPage.input.parse(input)),
      });
      tools.registryTool({
        name: 'exportJobs',
        description: '将实际观察到的岗位导出为 CSV 或 JSON 文件，返回文件路径及实际写入条数。未观察到的可选字段应省略；salary 仅记录明确薪资，招聘类别和招聘人数写入 rawSnippet，不得当作薪资。',
        input: exportJobsInputSchema,
        output: exportJobsOutputSchema,
        write: true,
        execute: async (input) => exportJobs(exportJobsInputSchema.parse(input)),
      });

      // 7. 实例化被测 SearchAgent（严格对齐 AgentRuntimeDependencies 纯依赖注入，杜绝外设泄漏）
      const agent = new SearchAgent({
        store,
        model,
        tools,
        runtimePolicy: {
          maxRunDurationMs: 180000,
        },
      });

      console.log(`[Smoke Agent] 启动 AgentRuntime 标准生命周期：认领并执行任务 (大模型: ${modelName})...`);

      // 8. 严格执行 AgentRuntime 标准生命周期模板 (claim -> run)
      const { run } = await agent.claim(taskId);
      const result = await agent.run(run.id);

      // 9. 验证执行终态
      expect(result.status, 'SearchAgent 执行状态必须达到 SUCCEEDED').toBe('SUCCEEDED');

      // 10. 验证持久化：任务实体达到终态
      const savedTask = await store.getTask(taskId);
      expect(savedTask, '底层 Store 必须能够查询到持久化的 Task 实体').toBeDefined();
      expect(savedTask?.status, '底层 Task 状态必须达到 SUCCEEDED 终态').toBe('SUCCEEDED');

      // 11. 坚硬断言：验证 vivo.csv 真实产物落盘
      expect(existsSync(targetCsvPath), `目标产物文件必须成功落盘至 ${targetCsvPath}`).toBe(true);

      const fileStats = statSync(targetCsvPath);
      expect(fileStats.size, '导出的 vivo.csv 文件大小必须大于 0 字节').toBeGreaterThan(0);

      const content = readFileSync(targetCsvPath, 'utf-8');
      const lines = content.trim().split(/\r?\n/).filter((line) => line.trim().length > 0);

      // 严格验证 CSV 表格结构：至少包含 1 行表头和至少 1 行真实岗位数据
      expect(lines.length, 'vivo.csv 必须至少包含表头与 1 行以上真实岗位数据').toBeGreaterThanOrEqual(2);

      const header = lines[0];
      console.log('[Smoke Agent] vivo.csv 导出成功！');
      console.log(`[Smoke Agent] 表头: ${header}`);
      console.log(`[Smoke Agent] 首条岗位: ${lines[1]}`);
      console.log(`[Smoke Agent] 提取到的总行数: ${lines.length}`);
    },
    240000, // 给大模型多轮推理 + Playwright 加载真实网络留出充足时间（4分钟）
  );
});
