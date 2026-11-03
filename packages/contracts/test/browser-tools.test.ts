import { describe, expect, it } from 'vitest';
import {
  browserToolSpecs,
  browserToolResultSchema,
  browserToolPolicy,
} from '../src/agent/tools.js';
import {
  exportJobsInputSchema,
  exportJobsOutputSchema,
  rawDiscoveredJobSchema,
  jobExtractionSchema,
  webSearchInputSchema,
  webSearchOutputSchema,
  webSearchResultItemSchema,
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

    // 6. EXTRACT 动作：支持 mapping、nextPageSelector 与 maxPages 默认解析
    const extractParsed = tool.input.parse({
      action: 'EXTRACT',
      pageRef: 'page-123',
      snapshotRef: 'snap-456',
      mapping: {
        rowSelector: '.job-item',
        company: '小米',
        fields: { title: { selector: '.title' } },
      },
      nextPageSelector: '.btn-next',
    });
    expect(extractParsed.action).toBe('EXTRACT');
    if (extractParsed.action === 'EXTRACT') {
      expect(extractParsed.nextPageSelector).toBe('.btn-next');
      expect(extractParsed.maxPages).toBe(20);
    }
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
  it('accepts evidenced jobs and extraction mappings without inventing platform IDs', () => {
    expect(rawDiscoveredJobSchema.parse({ title: 'Engineer', company: 'ACME' })).not.toHaveProperty('platformJobId');
    expect(jobExtractionSchema.safeParse({ rowSelector: 'article', company: 'ACME', fields: { title: { selector: 'h2' } } }).success).toBe(true);
    expect(rawDiscoveredJobSchema.safeParse({ title: ' ', company: 'ACME' }).success).toBe(false);
  });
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

  it('TC-EXP-CONTRACT-03: browserToolSpecs.exportJobs 元信息完备且与独立函数严格对齐 (One Tool = One Function)', () => {
    const exportTool = browserToolSpecs.exportJobs;
    expect(exportTool.description).toContain('导出');
    expect(exportTool.description).toContain('CSV 或 JSON');
    expect(exportTool.write).toBe(true);
    expect(exportTool.input).toBe(exportJobsInputSchema);
    expect(exportTool.output).toBe(exportJobsOutputSchema);

    // 校验 browserToolResultSchema 包装
    const resultSchema = browserToolResultSchema('exportJobs');
    expect(
      resultSchema.safeParse({
        status: 'SUCCESS',
        filePath: '/path/to/vivo.csv',
        fileName: 'vivo.csv',
        format: 'csv',
        count: 10,
      }).success
    ).toBe(true);
  });
});

describe('webSearch: 网页搜索引擎检索契约与入参出参校验测试集', () => {
  it('TC-SEARCH-CONTRACT-01: webSearchInputSchema 严格设防并提供默认值', () => {
    // 默认 limit 为 10
    const parsed = webSearchInputSchema.parse({
      query: 'AI 架构师 招聘',
    });
    expect(parsed.query).toBe('AI 架构师 招聘');
    expect(parsed.limit).toBe(10);

    // 显式指定 limit
    const custom = webSearchInputSchema.parse({
      query: '  前端开发  ',
      limit: 20,
    });
    expect(custom.query).toBe('前端开发');
    expect(custom.limit).toBe(20);

    // 空 query 拦截
    expect(webSearchInputSchema.safeParse({ query: '' }).success).toBe(false);
    expect(webSearchInputSchema.safeParse({ query: '   ' }).success).toBe(false);

    // limit 边界校验 (min: 1, max: 50)
    expect(webSearchInputSchema.safeParse({ query: '测试', limit: 0 }).success).toBe(false);
    expect(webSearchInputSchema.safeParse({ query: '测试', limit: 51 }).success).toBe(false);
  });

  it('TC-SEARCH-CONTRACT-02: webSearchOutputSchema 校验 SUCCESS / NEED_TAKEOVER / TIMED_OUT / FAILED 鉴别联合分支', () => {
    // 1. 成功出参 (SUCCESS)
    const successRes = {
      status: 'SUCCESS',
      query: 'vivo 校园招聘',
      results: [
        {
          title: 'vivo 校园招聘官网',
          url: 'https://hr-campus.vivo.com',
          snippet: '欢迎加入 vivo 校园招聘，探索未来科技。',
        },
      ],
      total: 1,
    };
    expect(webSearchOutputSchema.safeParse(successRes).success).toBe(true);

    // snippet 缺省时应提供默认空字符串
    const emptySnippetRes = {
      status: 'SUCCESS',
      query: 'vivo 校园招聘',
      results: [
        {
          title: 'vivo 校园招聘官网',
          url: 'https://hr-campus.vivo.com',
        },
      ],
    };
    const parsed = webSearchOutputSchema.safeParse(emptySnippetRes);
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.status === 'SUCCESS') {
      expect(parsed.data.results[0].snippet).toBe('');
    }

    // 非法 URL 必须被拦截 (必须是合法 HTTPS)
    expect(
      webSearchOutputSchema.safeParse({
        status: 'SUCCESS',
        query: 'test',
        results: [{ title: 'test', url: 'not-a-valid-url' }],
      }).success
    ).toBe(false);

    // 2. 接管出参 (NEED_TAKEOVER)
    expect(
      webSearchOutputSchema.safeParse({
        status: 'NEED_TAKEOVER',
        reason: 'SECURITY_CHECK',
        message: '触发搜索引擎反爬验证',
      }).success
    ).toBe(true);

    // 3. 超时出参 (TIMED_OUT)
    expect(
      webSearchOutputSchema.safeParse({
        status: 'TIMED_OUT',
        error: '检索网络请求超时',
      }).success
    ).toBe(true);

    // 4. 失败出参 (FAILED)
    expect(
      webSearchOutputSchema.safeParse({
        status: 'FAILED',
        error: '检索服务不可用',
      }).success
    ).toBe(true);
  });

  it('TC-SEARCH-CONTRACT-03: browserToolSpecs.webSearch 元信息完备、只读且与独立函数严格对齐 (One Tool = One Function)', () => {
    const searchTool = browserToolSpecs.webSearch;
    expect(searchTool.description).toContain('搜索引擎');
    expect(searchTool.write).toBe(false);
    expect(searchTool.input).toBe(webSearchInputSchema);
    expect(searchTool.output).toBe(webSearchOutputSchema);

    // 校验 browserToolResultSchema 包装
    const resultSchema = browserToolResultSchema('webSearch');
    expect(
      resultSchema.safeParse({
        status: 'SUCCESS',
        query: '校招',
        results: [],
      }).success
    ).toBe(true);

    // 标准通用工具失败格式（toolFailureSchema）也能被兼容捕获
    expect(
      resultSchema.safeParse({
        ok: false,
        error: { code: 'SEARCH_RATE_LIMITED', message: '频控限制' },
      }).success
    ).toBe(true);
  });

  it('TC-SEARCH-CONTRACT-04: webSearchInputSchema 领域参数设防与默认值解析', () => {
    // 默认值设防：excludeAggregators 为 false，portalType 为 general
    const defaultParsed = webSearchInputSchema.parse({ query: '小米 实习' });
    expect(defaultParsed.excludeAggregators).toBe(false);
    expect(defaultParsed.portalType).toBe('general');
    expect(defaultParsed.siteDomains).toBeUndefined();

    // 显式指定领域参数
    const domainParsed = webSearchInputSchema.parse({
      query: '小米 实习',
      siteDomains: ['mi.com', 'xiaomi.com', 'mioffice.cn'],
      excludeAggregators: true,
      portalType: 'internship',
    });
    expect(domainParsed.siteDomains).toEqual(['mi.com', 'xiaomi.com', 'mioffice.cn']);
    expect(domainParsed.excludeAggregators).toBe(true);
    expect(domainParsed.portalType).toBe('internship');

    // 域名数量限制防御（上限 20 个）
    const overlongDomains = Array.from({ length: 21 }, (_, i) => `site${i}.com`);
    expect(webSearchInputSchema.safeParse({ query: '测试', siteDomains: overlongDomains }).success).toBe(false);

    // 非法 portalType 拦截
    expect(webSearchInputSchema.safeParse({ query: '测试', portalType: 'illegal' as any }).success).toBe(false);
  });

  it('TC-SEARCH-CONTRACT-05: webSearchResultItemSchema 领域元数据属性向前兼容', () => {
    // 基础结果向前兼容
    const baseItem = {
      title: '小米招聘官网',
      url: 'https://hr.xiaomi.com',
    };
    const parsedBase = webSearchResultItemSchema.parse(baseItem);
    expect(parsedBase.domainMatch).toBeUndefined();
    expect(parsedBase.isJobHub).toBeUndefined();

    // 携带领域元数据
    const domainItem = {
      title: '小米实习生招聘 - 飞书',
      url: 'https://xiaomi.jobs.f.mioffice.cn/internship/',
      snippet: '566 个在招岗位',
      domainMatch: true,
      isJobHub: true,
    };
    const parsedDomain = webSearchResultItemSchema.parse(domainItem);
    expect(parsedDomain.domainMatch).toBe(true);
    expect(parsedDomain.isJobHub).toBe(true);
  });
});
