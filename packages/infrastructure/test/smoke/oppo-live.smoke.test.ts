import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NetworkInterceptionInput } from '@paochi/contracts';
import { PlaywrightBrowserDriver } from '../../src/browser.js';

describe('PlaywrightBrowserDriver: OPPO 真实招聘页网络窃听实弹冒烟测试', () => {
  let driver: PlaywrightBrowserDriver;

  beforeAll(() => {
    // 实例化被测外设模块，模块自主管理浏览器生命周期
    driver = new PlaywrightBrowserDriver();
  });

  afterAll(async () => {
    // 测试结束后安全关闭浏览器进程
    await driver.close();
  });

  it('SMOKE-OPPO-01: 能自主拉起真实 Chromium 并成功窃听 OPPO 真实寻梦实习岗位接口', async () => {
    const input: NetworkInterceptionInput = {
      targetUrl: 'https://careers.oppo.com/university/oppo/campus/post?recruitType=Intern',
      urlPattern: 'position/pageNew',
      method: 'POST',
      timeoutMs: 35000,
      postExtractAction: 'WAIT_ONLY',
      headless: true,
      channel: 'chrome',
    };

    console.log('[Smoke] 开始实弹请求真实 OPPO 网页...');
    const result = await driver.interceptNetworkJobs(input);

    expect(result.status, '真实 OPPO 请求必须返回 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.httpStatus).toBe(200);
    expect(result.interceptedUrl).toContain('openapi/position/pageNew');

    // 坚硬断言：直接解析真实载荷
    const payload = result.payload as {
      code?: number;
      data?: {
        records?: Array<{
          positionName: string;
          workCityName: string;
          positionDesc: string;
        }>;
        total?: number;
      };
    };

    const records = payload.data?.records;
    expect(records, 'OPPO 接口必须返回 records 数组').toBeDefined();
    expect(records!.length, '岗位数量必须大于 0').toBeGreaterThan(0);

    // 验证首条真实岗位核心字段
    const firstJob = records![0];
    expect(firstJob.positionName, '首条岗位名称不能为空').toBeTruthy();
    expect(firstJob.workCityName, '首条工作城市不能为空').toBeTruthy();
    expect(firstJob.positionDesc, '首条岗位描述不能为空').toBeTruthy();

    console.log(`[Smoke] 成功窃听到 OPPO 真实岗位！总数: ${payload.data?.total || records!.length}`);
    console.log(`[Smoke] 首条岗位: ${firstJob.positionName} (${firstJob.workCityName})`);
  }, 45000);
});
