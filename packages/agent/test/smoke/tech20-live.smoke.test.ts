import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exportJobsOutputSchema, type Task } from '@paochi/contracts';
import { SqliteRuntimeStore } from '../../../infrastructure/src/store.js';
import { ModelPort } from '../../../infrastructure/src/model.js';
// 严格遵守规范：测试超前于源码与依赖容缺原则，SearchAgent 必须由 runtime.ts 实现并导出
import { SearchAgent } from '../../src/runtime.js';

describe('SearchAgent: 20 家科技公司实习招聘多源检索与独立表格导出实弹冒烟测试', () => {
  let activeStore: SqliteRuntimeStore | undefined;
  afterEach(() => { activeStore?.close(); activeStore = undefined; });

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

      // 2. 使用正式 SQLite 存储；每个任务单独输出目录，避免历史文件充数。
      const store = new SqliteRuntimeStore(resolve('data/app.sqlite'));
      activeStore = store;
      const resumeTaskId = process.env.PAOCHI_RESUME_TASK_ID;
      const previousTask = resumeTaskId ? await store.getTask(resumeTaskId) : undefined;
      if (resumeTaskId && !previousTask) throw new Error('RESUME_TASK_NOT_FOUND');
      const taskId = previousTask?.id ?? crypto.randomUUID();
      const defaultDevResultDir = previousTask && typeof previousTask.payload.outputDir === 'string'
        ? previousTask.payload.outputDir : resolve('data/tmp/tech20', taskId);

      // 3. 编写用户第一次询问 (First Inquiry)，考验 Agent 主动检索各公司官网、抓取岗位并分别导出表格的能力
      const firstInquiry = `请检索 20 家中国大陆科技公司的实习招聘，通过搜索引擎发现各家科技公司的官方招聘网站与校招/实习入口，然后找到对应的实习岗位，并为每家公司分别导出 CSV 表格到 ${defaultDevResultDir}/<公司名>.csv，共交付 20 个独立公司的 CSV 表格。`;

      // 4. 准备初始 Task 实体（遵守 taskSchema）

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
      if (!previousTask) await store.seedTask(initialTask);

      // 5. 初始化大模型通信端口 (ModelPort)
      const timeoutMs = 180000;
      const rawModel = new ModelPort({
        protocol,
        base_url: baseURL,
        api_key: apiKey,
        model: modelName,
        timeout: timeoutMs,
        firstByteTimeoutMs: 60000,
        idleTimeoutMs: 30000,
      });
      let modelRequests = 0;
      const model = { callModel: async (params: Parameters<ModelPort['callModel']>[0]) => {
        const started = Date.now();
        const requestId = ++modelRequests;
        console.log(`[Smoke Tech20] 发起第 ${requestId} 次模型调用 (timeout=${timeoutMs}ms)...`);
        try {
          const response = await rawModel.callModel(params);
          console.log('[Smoke Tech20] model 成功:', { request: requestId,
            inputCharacters: JSON.stringify(params).length, outputCharacters: JSON.stringify(response).length,
            durationMs: Date.now() - started, tools: response.tool_calls?.map(call => call.name) ?? [] });
          return response;
        } catch (error) {
          console.error('[Smoke Tech20 Diagnoser] model 调用发生异常/超时:', {
            request: requestId,
            elapsedMs: Date.now() - started,
            timeoutConfiguredMs: timeoutMs,
            errorMessage: (error as Error).message,
            retryable: (error as { retryable?: boolean }).retryable,
            diagnostic: error instanceof Error && 'diagnostic' in error ? error.diagnostic : undefined,
          });
          throw error;
        }
      } };

      // 6. 实例化被测 SearchAgent（不需要外部依赖注入 tools，由 SearchAgent 内部自行注册工具）
      const agent = new SearchAgent({
        store,
        jobBatchStore: store,
        model,
        runtimePolicy: {
          maxRunDurationMs: 1200000,
          maxModelCalls: 80,
          maxToolCalls: 120,
        },
      });

      console.log(`[Smoke Tech20] 启动 SearchAgent 多源科技公司实习检索任务 (大模型: ${modelName})...`);

      // 8. 严格执行 AgentRuntime 标准生命周期模板 (claim -> run)
      console.log('[Smoke Tech20] taskId:', taskId);
      const { run } = previousTask ? await agent.resume(taskId) : await agent.claim(taskId);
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
      const receipts = [];
      for (const message of result.checkpoint?.messages ?? []) for (const call of message.tool_calls ?? []) {
        if (call.function.name !== 'exportJobs') continue;
        const execution = await store.getToolExecution(taskId, call.id);
        const parsed = exportJobsOutputSchema.safeParse(execution?.result);
        if (parsed.success && parsed.data.status === 'SUCCESS') receipts.push(parsed.data);
      }
      const files = new Map(receipts.map(receipt => [resolve(receipt.filePath), receipt]));
      expect(files.size, '仅本次任务真实回执可以计入交付').toBeGreaterThanOrEqual(20);
      for (const receipt of files.values()) {
        expect(receipt.batchRefs?.length).toBeGreaterThan(0);
        expect(receipt.collectionStatus).toBe('COMPLETE');
        const actualRows = readFileSync(receipt.filePath, 'utf8').trim().split(/\r?\n/).length - 1;
        expect(actualRows, '文件条数必须等于批次累计回执').toBe(receipt.count);
      }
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
    1260000, // Run 仍为20分钟；测试额外留1分钟供检查点提交与资源关闭。
  );
});
