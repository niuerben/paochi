import { describe, expect, it } from 'vitest';
import { getJobPage } from '../../src/browser.js';

describe('browser: OPPO 真实招聘页网络访问实弹冒烟测试', () => {
  it('SMOKE-OPPO-01: 能自主拉起真实 Chromium 并成功获取 OPPO 真实校招页面语义快照', async () => {
    console.log('[Smoke] 开始实弹请求真实 OPPO 网页...');
    const result = await getJobPage({
      action: 'OPEN',
      url: 'https://careers.oppo.com/university/oppo/campus/post?recruitType=Intern',
      timeoutMs: 35000,
    });

    expect(['SUCCESS', 'NEED_TAKEOVER']).toContain(result.status);
    if (result.status === 'SUCCESS') {
      expect(result.url).toContain('oppo.com');
      expect(result.text.length).toBeGreaterThan(0);
      expect(Array.isArray(result.elements)).toBe(true);
    }
  }, 45000);
});
