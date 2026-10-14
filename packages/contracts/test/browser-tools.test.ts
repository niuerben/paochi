import { describe, expect, it } from 'vitest';
import {
  browserToolSpecs,
  browserToolResultSchema,
  browserToolPolicy,
} from '../src/agent/tools.js';
import {
  exportJobsInputSchema,
  exportJobsOutputSchema,
} from '../src/infrastructure/browser.js';

describe('browserToolSpecs: getJobPage 工具契约与入参出参校验测试集', () => {
  const tool = browserToolSpecs.getJobPage;

  it('TC-TOOL-01: 工具元信息完备且描述精炼清晰', () => {
    expect(tool.description).toContain('操控浏览器页面并获取精简语义快照');
    expect(tool.description).toContain('OPEN');
    expect(tool.description).toContain('CLICK');
    expect(tool.write).toBe(true);
    expect(browserToolPolicy.activation).toBe('ALWAYS_AVAILABLE');
  });

  it('TC-TOOL-02: 严格校验五类原子交互 action 入参 (OPEN / OBSERVE / CLICK / FILL / SET_CHECKED)', () => {
    // 1. OPEN 动作：必须是合法 HTTPS 或 HTTP URL
    expect(
      tool.input.safeParse({ action: 'OPEN', url: 'https://careers.oppo.com' }).success,
      '合法 URL 的 OPEN 动作必须通过校验'
    ).toBe(true);

    expect(
      tool.input.safeParse({ action: 'OPEN', url: 'invalid-url' }).success,
      '非法 URL 必须被拦截'
    ).toBe(false);

    // 2. OBSERVE 动作：必须具备 pageRef
    expect(
      tool.input.safeParse({ action: 'OBSERVE', pageRef: 'page-123' }).success
    ).toBe(true);
    expect(
      tool.input.safeParse({ action: 'OBSERVE' }).success,
      '缺少 pageRef 必须拦截'
    ).toBe(false);

    // 3. CLICK 动作：必须具备 pageRef 和 elementRef
    expect(
      tool.input.safeParse({ action: 'CLICK', pageRef: 'page-123', elementRef: 'btn-intern' }).success
    ).toBe(true);
    expect(
      tool.input.safeParse({ action: 'CLICK', pageRef: 'page-123' }).success,
      'CLICK 动作缺少 elementRef 必须拦截'
    ).toBe(false);

    // 4. FILL 动作：必须具备 pageRef、elementRef 和 value
    expect(
      tool.input.safeParse({
        action: 'FILL',
        pageRef: 'page-123',
        elementRef: 'input-keyword',
        value: 'AI Agent',
      }).success
    ).toBe(true);
    expect(
      tool.input.safeParse({
        action: 'FILL',
        pageRef: 'page-123',
        elementRef: 'input-keyword',
      }).success,
      'FILL 动作缺少 value 必须拦截'
    ).toBe(false);

    // 5. SET_CHECKED 动作：必须具备 boolean 类型的 checked
    expect(
      tool.input.safeParse({
        action: 'SET_CHECKED',
        pageRef: 'page-123',
        elementRef: 'checkbox-remote',
        checked: true,
      }).success
    ).toBe(true);
    expect(
      tool.input.safeParse({
        action: 'SET_CHECKED',
        pageRef: 'page-123',
        elementRef: 'checkbox-remote',
        checked: 'yes', // 错误类型
      }).success,
      'checked 必须为布尔类型'
    ).toBe(false);
  });

  it('TC-TOOL-03: 严格校验出参快照结构与异常分支', () => {
    // 1. 成功出参（SUCCESS）：校验完整快照与元素属性
    const validSuccessOutput = {
      status: 'SUCCESS',
      pageRef: 'page-888',
      url: 'https://careers.oppo.com/campus',
      title: 'OPPO校园招聘',
      text: '职位列表：全栈工程师、算法专家...',
      truncated: false,
      elements: [
        {
          elementRef: 'el-1',
          role: 'button',
          label: '实习生招聘',
          group: 'navigation',
          enabled: true,
        },
      ],
    };
    expect(tool.output.safeParse(validSuccessOutput).success).toBe(true);

    // 2. 异常出参分支（NEED_TAKEOVER / TIMED_OUT / FAILED）
    expect(
      tool.output.safeParse({
        status: 'NEED_TAKEOVER',
        reason: 'SLIDER_CAPTCHA',
        message: '请拖动滑块完成验证',
        takeoverUrl: 'https://sec.example.com/captcha',
      }).success
    ).toBe(true);

    expect(
      tool.output.safeParse({
        status: 'TIMED_OUT',
        error: '页面加载超时',
      }).success
    ).toBe(true);

    expect(
      tool.output.safeParse({
        status: 'FAILED',
        error: '浏览器崩溃',
      }).success
    ).toBe(true);
  });

  it('TC-TOOL-04: 校验通过 browserToolResultSchema 包装后的工具回执格式', () => {
    const resultSchema = browserToolResultSchema('getJobPage');

    // 正常结果通过
    expect(
      resultSchema.safeParse({
        status: 'SUCCESS',
        pageRef: 'page-1',
        url: 'https://example.com',
        title: '示例招聘',
        text: '正文',
        truncated: false,
        elements: [],
      }).success
    ).toBe(true);

    // 标准通用工具失败格式（toolFailureSchema）也能被兼容捕获
    expect(
      resultSchema.safeParse({
        ok: false,
        error: { code: 'EXECUTION_REJECTED', message: '工具被风控拦截' },
      }).success
    ).toBe(true);
  });
});

describe('exportJobs: 岗位数据导出契约与入参出参校验测试集', () => {
  it('TC-EXP-CONTRACT-01: exportJobsInputSchema 严格设防并提供默认值', () => {
    // 默认 format 为 csv
    const parsed = exportJobsInputSchema.parse({
      jobs: [
        {
          platformJobId: 'oppo-101',
          title: 'AI 架构师',
          company: 'OPPO',
          location: '深圳',
          salary: '40-60K',
          url: 'https://careers.oppo.com/campus/101',
        },
      ],
    });
    expect(parsed.format).toBe('csv');
    expect(parsed.jobs).toHaveLength(1);

    // 显式指定 json 格式及可选路径
    const custom = exportJobsInputSchema.parse({
      jobs: [],
      format: 'json',
      fileName: 'jobs.json',
      exportDir: './dist',
      outputPath: './dist/jobs.json',
    });
    expect(custom.format).toBe('json');
    expect(custom.fileName).toBe('jobs.json');

    // 非法 format 拦截
    expect(
      exportJobsInputSchema.safeParse({
        jobs: [],
        format: 'xml',
      }).success
    ).toBe(false);

    // 缺少必要字段的 job 项拦截
    expect(
      exportJobsInputSchema.safeParse({
        jobs: [{ title: '缺少 platformJobId' }],
      }).success
    ).toBe(false);
  });

  it('TC-EXP-CONTRACT-02: exportJobsOutputSchema 校验 SUCCESS 与 FAILED 鉴别联合分支', () => {
    // 1. 成功出参
    const successRes = {
      status: 'SUCCESS',
      filePath: '/path/to/oppo.csv',
      fileName: 'oppo.csv',
      format: 'csv',
      count: 237,
      content: 'platformJobId,title,company\noppo-1,工程师,OPPO',
    };
    expect(exportJobsOutputSchema.safeParse(successRes).success).toBe(true);

    // 2. 失败出参
    const failedRes = {
      status: 'FAILED',
      error: '导出文件系统写入权限不足',
    };
    expect(exportJobsOutputSchema.safeParse(failedRes).success).toBe(true);

    // 3. 缺少必要错误信息的失败出参应被拦截
    expect(
      exportJobsOutputSchema.safeParse({
        status: 'FAILED',
      }).success
    ).toBe(false);
  });
});
