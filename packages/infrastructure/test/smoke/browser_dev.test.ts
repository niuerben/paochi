import { describe, expect, it } from 'vitest';
import { getJobPage, exportJobs } from '../../src/browser.js';

describe('browser: 真实浏览器快照访问与格式化导出冒烟测试', () => {
  it('SMOKE-DEV-01: 访问真实页面并能成功导出格式化岗位 CSV', async () => {
    const pageResult = await getJobPage({
      action: 'OPEN',
      url: 'https://careers.oppo.com/university/oppo/campus/post',
      timeoutMs: 35000,
    });

    expect(['SUCCESS', 'NEED_TAKEOVER']).toContain(pageResult.status);

    const exportResult = await exportJobs({
      jobs: [
        {
          title: '前端开发实习生',
          company: 'OPPO',
          url: 'https://careers.oppo.com/university/oppo/campus/post',
          platformJobId: 'oppo_test_01',
          locations: ['深圳'],
          categories: ['技术类'],
          rawSnippet: '前端开发职责描述',
        },
      ],
      format: 'csv',
    });

    expect(exportResult.status).toBe('SUCCESS');
    if (exportResult.status === 'SUCCESS') {
      expect(exportResult.count).toBe(1);
      expect(exportResult.format).toBe('csv');
      expect(exportResult.content).toContain('前端开发实习生');
    }
  }, 45000);
});
