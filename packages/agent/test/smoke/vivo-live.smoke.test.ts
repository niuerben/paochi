import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RuntimeStorePort } from '@paochi/contracts';
// 严格遵守规范：测试超前于源码与依赖容缺原则，SearchAgent 与 InMemoryRuntimeStore 必须由源码实现并导出
import { SearchAgent } from '../../src/search-agent.js';
import { InMemoryRuntimeStore } from '../../src/store.js';

describe('SearchAgent: vivo 校招真实大模型端到端搜索与导出实弹冒烟测试', () => {
  const defaultDevResultDir = resolve(__dirname, 'dev_result');
  const targetCsvPath = resolve(defaultDevResultDir, 'vivo.csv');

  it(
    'SMOKE-AGENT-VIVO-01: 驱动真实大模型与 Playwright 探索 vivo 校招主页并成功导出 vivo.csv',
    async () => {
      // 1. 获取并断言真实大模型配置环境
      const apiKey = (process.env.MODEL_API_KEY || process.env.TEST_MODEL_API_KEY || '').trim();
      const baseURL = process.env.MODEL_BASE_URL || process.env.TEST_MODEL_BASE_URL || 'https://api.deepseek.com';
      const modelName = process.env.MODEL_NAME || process.env.TEST_MODEL_NAME || 'deepseek-chat';

      expect(
        apiKey,
        '必须在 .env 中配置 MODEL_API_KEY (或 TEST_MODEL_API_KEY) 才能执行真实大模型实弹冒烟测试',
      ).toBeTruthy();

      // 2. 严格依赖注入：实例化底层存储端口（RuntimeStorePort）
      const store: RuntimeStorePort = new InMemoryRuntimeStore();

      // 3. 实例化 SearchAgent 被测类（显式注入 store 与外设依赖）
      const agent = new SearchAgent({
        store,
        model: {
          apiKey,
          baseURL,
          model: modelName,
        },
        browser: {
          headless: true,
          channel: 'chrome',
        },
        timeoutMs: 180000,
      });

      console.log(`[Smoke Agent] 开始驱动真实大模型 (${modelName}) 访问 vivo 招聘并检索岗位...`);

      // 4. 驱动端到端岗位搜索与落盘
      const result = await agent.run({
        targetUrl: 'https://hr-campus.vivo.com/',
        goal: '检索 vivo 校园招聘岗位，提取岗位名称、地点、类别及投递链接，并导出为 CSV 表格',
        outputFile: targetCsvPath,
      });

      // 5. 验证执行结果状态
      expect(result.status, 'SearchAgent 执行状态必须为 SUCCEEDED 或 SUCCESS').toMatch(/^(SUCCEEDED|SUCCESS)$/);

      // 6. 验证存储端口：任务与执行检查点被完整持久化
      if (result.taskId) {
        const savedTask = await store.getTask(result.taskId);
        expect(savedTask, '底层 Store 必须能够查询到持久化的 Task 实体').toBeDefined();
        expect(savedTask?.status, '底层 Task 状态必须达到 SUCCEEDED 终态').toBe('SUCCEEDED');
      }

      // 7. 坚硬断言：验证 vivo.csv 真实产物落盘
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
