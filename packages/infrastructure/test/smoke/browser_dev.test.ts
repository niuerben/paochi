import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NetworkInterceptionInput } from '@paochi/contracts';
import { JobSearchPort } from '../../src/browser.js';

describe('JobSearchPort: 开发者调试窃听与结果落盘测试 (interceptNetworkJobs_dev)', () => {
  let driver: JobSearchPort;
  const defaultDevResultDir = resolve(__dirname, 'dev_result');

  beforeAll(() => {
    // 实例化被测外设模块，严格同名 JobSearchPort
    driver = new JobSearchPort();
  });

  afterAll(async () => {
    // 资源关闭完全由函数内部生命周期自理
  });

  it('SMOKE-DEV-01: interceptNetworkJobs_dev 必须拉到底部并翻页到底，将全量校招岗位（237条）导出到 oppo.csv', async () => {
    // 目标网页：OPPO 校招全量招聘页面（不加 ?recruitType=Intern 过滤，全量共 237 条岗位，单页 10 条共 24 页）
    const input: NetworkInterceptionInput = {
      targetUrl: 'https://careers.oppo.com/university/oppo/campus/post',
      urlPattern: 'position/pageNew',
      method: 'POST',
      timeoutMs: 120000, // 24 页翻页耗时，给予充足 120s 超时时间
      postExtractAction: 'PAGINATE_ALL', // 核心要求：既拉到底部，又翻页到底
      maxPages: 30, // 237 条按 10条/页 计算约 24 页，上限设定为 30
      headless: true,
      channel: 'chrome',
    };

    console.log('[Smoke Dev] 执行全量网络窃听：拉到底部 + 连续翻页到底 并导出 oppo.csv...');
    const result = await driver.interceptNetworkJobs_dev(input, {
      exportDir: defaultDevResultDir,
      fileName: 'oppo.csv',
    });

    // 1. 验证网络窃听功能与多页收集成功
    expect(result.status, '请求状态必须为 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.httpStatus).toBe(200);
    expect(result.interceptedUrl).toContain('openapi/position/pageNew');

    // 2. 严格断言：从 OPPO 真实接口响应体拿到官方总数 total
    const payload = result.payload as {
      code?: number;
      data?: {
        records?: Array<unknown>;
        total?: number;
      };
      // 多页合并导出的聚合载荷场景
      allRecords?: Array<unknown>;
      total?: number;
    };

    const oppoTotal = payload.data?.total ?? payload.total;
    expect(oppoTotal, 'OPPO 接口数据中必须包含明确的官方岗位总数 total').toBeDefined();
    expect(oppoTotal!, '全量 OPPO 校招岗位总数必须不低于 200 条（当前真实规模约 237 条）').toBeGreaterThanOrEqual(200);

    // 3. 验证精确导出文件 oppo.csv 是否存在
    const expectedCsvPath = resolve(defaultDevResultDir, 'oppo.csv');
    expect(
      existsSync(expectedCsvPath),
      `导出目标表格文件 [${expectedCsvPath}] 必须存在`
    ).toBe(true);

    // 4. 铁证断言：CSV 数据行数（去掉 1 行表头）必须严格等于 OPPO 官方披露的总记录数 oppoTotal
    const fileContent = readFileSync(expectedCsvPath, 'utf-8');
    const lines = fileContent.trim().split('\n').filter(Boolean);
    const dataRowCount = lines.length - 1;

    expect(
      dataRowCount,
      `导出的 CSV 数据行数 (${dataRowCount}) 必须完全等于 OPPO 官方接口报告的总数 (${oppoTotal})，少一条即代表未翻页到底`
    ).toBe(oppoTotal);

    expect(lines[0], 'CSV 首行必须包含关键列字段').toMatch(/(岗位|职位|title|position|name)/i);

    console.log(`[Smoke Dev] 成功验证翻页到底！OPPO 官方岗位总数: ${oppoTotal}, CSV 导出数据行数: ${dataRowCount}`);
  }, 150000);

  it('SMOKE-DEV-02: interceptNetworkJobs_dev 窃听 vivo 全量校招（含实习，251条）并翻页到底，导出到 vivo.csv', async () => {
    // 目标网页：vivo 全量校园招聘页面（含实习，北森 italent 架构，通过 /api/Jobad/GetJobAdPageList 拉取，全量共 251 条岗位）
    const input: NetworkInterceptionInput = {
      targetUrl: 'https://hr-campus.vivo.com/jobs',
      urlPattern: 'Jobad/GetJobAdPageList',
      method: 'POST',
      timeoutMs: 150000,
      postExtractAction: 'PAGINATE_ALL',
      maxPages: 30, // vivo 每页 20 条，251 条共需翻 13 页
      headless: true,
      channel: 'chrome',
    };

    console.log('[Smoke Dev Vivo] 执行全量网络窃听：拉到底部 + 连续翻页到底（目标 251 条）并导出 vivo.csv...');
    const result = await driver.interceptNetworkJobs_dev(input, {
      exportDir: defaultDevResultDir,
      fileName: 'vivo.csv',
    });

    // 1. 验证网络窃听功能与多页收集成功
    expect(result.status, '请求状态必须为 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.httpStatus).toBe(200);
    expect(result.interceptedUrl).toContain('Jobad/GetJobAdPageList');

    // 2. 严格断言：从 vivo 真实接口响应体拿到官方总数 Count（vivo 官方披露的全量总记录数为 251）
    const payload = result.payload as {
      Count?: number;
      Total?: number;
      Data?: Array<unknown>;
      allRecords?: Array<unknown>;
      total?: number;
    };

    const vivoTotal = payload.Count ?? payload.Total ?? payload.total;
    expect(vivoTotal, 'vivo 接口数据中必须包含明确的官方岗位总数 Count/Total').toBeDefined();
    expect(vivoTotal!, 'vivo 全量招聘岗位总数必须不低于 200 条（当前真实规模为 251 条）').toBeGreaterThanOrEqual(200);

    // 3. 验证精确导出文件 vivo.csv 是否存在
    const expectedCsvPath = resolve(defaultDevResultDir, 'vivo.csv');
    expect(
      existsSync(expectedCsvPath),
      `导出目标表格文件 [${expectedCsvPath}] 必须存在`
    ).toBe(true);

    // 4. 铁证断言：CSV 数据行数（去掉 1 行表头）必须严格等于 vivo 官方披露的总记录数 vivoTotal (251)
    const fileContent = readFileSync(expectedCsvPath, 'utf-8');
    const lines = fileContent.trim().split('\n').filter(Boolean);
    const dataRowCount = lines.length - 1;

    expect(
      dataRowCount,
      `导出的 CSV 数据行数 (${dataRowCount}) 必须完全等于 vivo 官方接口报告的总数 (${vivoTotal})，少一条即代表未翻页到底`
    ).toBe(vivoTotal);

    expect(lines[0], 'CSV 首行必须包含关键列字段').toMatch(/(岗位|职位|title|JobAdName|name)/i);

    console.log(`[Smoke Dev Vivo] 成功验证翻页到底！vivo 官方岗位总数: ${vivoTotal}, CSV 导出数据行数: ${dataRowCount}`);
  }, 180000);
});
