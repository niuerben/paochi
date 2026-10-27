import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportJobsInput, GetJobPageInput, RawDiscoveredJob, WebSearchInput, WebSearchOutput } from '@paochi/contracts';
import { webSearchOutputSchema } from '@paochi/contracts';
import * as browserModule from '../src/browser.js';
import { exportJobs, getJobPage } from '../src/browser.js';

// 严格遵守规范：测试超前于源码与依赖容缺原则，webSearch 契约函数必须由 browser.ts 实现并导出
const { webSearch } = browserModule as unknown as {
  webSearch: (input: WebSearchInput) => Promise<WebSearchOutput>;
};

describe('getJobPage: 页面原子交互与语义快照探索测试集', () => {
  let server: Server;
  let serverPort: number;
  let baseUrl: string;

  beforeAll(async () => {
    // 本地 HTTP 靶场服务，提供典型招聘官网交互形态（Tabs切换、搜索输入、条件筛选、安全挑战）
    await new Promise<void>((resolve) => {
      server = createServer((req, res) => {
        const url = new URL(req.url || '/', `http://localhost:${serverPort}`);

        // 1. 招聘官网首页：带有导航、Tab、输入框与筛选框
        if (url.pathname === '/portal') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head>
                <title>泡池未来科技 - 校园招聘</title>
              </head>
              <body>
                <header>
                  <nav>
                    <a href="/portal">首页</a>
                    <a href="/portal?tab=campus" class="tab-item active" id="tab-campus">应届生招聘</a>
                    <a href="/portal?tab=intern" class="tab-item" id="tab-intern">实习生招聘</a>
                  </nav>
                </header>

                <main>
                  <section class="search-bar">
                    <input type="text" id="keyword-input" placeholder="输入岗位或关键词" />
                    <button id="search-btn">搜索职位</button>
                  </section>

                  <section class="filters">
                    <label>
                      <input type="checkbox" id="remote-check" /> 仅看支持远程办公
                    </label>
                  </section>

                  <section id="job-list">
                    <h2>在招岗位 (共 2 条)</h2>
                    <div class="job-card" id="job-1">
                      <h3>AI Agent 核心研发工程师</h3>
                      <p>工作地点：上海 · 经验要求：在校/应届 · 薪资：25-40K</p>
                      <a href="/jobs/1" id="detail-job-1">查看详情</a>
                    </div>
                    <div class="job-card" id="job-2">
                      <h3>大模型数据算法专家</h3>
                      <p>工作地点：北京 · 经验要求：应届硕博 · 薪资：35-55K</p>
                      <a href="/jobs/2" id="detail-job-2">查看详情</a>
                    </div>
                  </section>

                  <div id="dynamic-status" style="margin-top:20px;">当前状态：就绪</div>
                </main>

                <script>
                  // 模拟前端点击实习生 Tab 后的动态交互变化
                  document.getElementById('tab-intern').addEventListener('click', (e) => {
                    e.preventDefault();
                    document.getElementById('tab-campus').classList.remove('active');
                    document.getElementById('tab-intern').classList.add('active');
                    document.getElementById('dynamic-status').innerText = '当前展示：实习生岗位列表 (共 1 条)';
                    document.getElementById('job-list').innerHTML = '<h2>在招岗位 (共 1 条)</h2><div class="job-card" id="job-intern-1"><h3>Agent 架构实习生 (2027届)</h3><p>工作地点：深圳</p></div>';
                  });

                  // 模拟搜索框输入与点击
                  document.getElementById('search-btn').addEventListener('click', () => {
                    const kw = document.getElementById('keyword-input').value;
                    document.getElementById('dynamic-status').innerText = '搜索关键词已触发: ' + kw;
                  });

                  // 模拟 Checkbox 勾选
                  document.getElementById('remote-check').addEventListener('change', (e) => {
                    document.getElementById('dynamic-status').innerText = '远程筛选状态: ' + (e.target.checked ? '已开启' : '已关闭');
                  });
                </script>
              </body>
            </html>
          `);
          return;
        }

        // 2. 安全挑战页面：触发风控拦截
        if (url.pathname === '/blocked-challenge') {
          res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>访问受限 - 安全验证</title></head>
              <body>
                <div>请拖动下方滑块完成安全验证以继续访问</div>
                <div id="captcha">SLIDER_CAPTCHA</div>
              </body>
            </html>
          `);
          return;
        }

        // 3. 受控输入框与同名搜索框测试路由（真实工业级受控组件与同名 header 搜索框）
        if (url.pathname === '/controlled-search') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>受控输入与双搜索框靶场</title></head>
              <body>
                <header>
                  <div class="header-search-wrap">
                    <input type="text" id="header-keyword" placeholder="搜索职位关键词" />
                    <button id="header-btn">全局搜索</button>
                  </div>
                </header>
                <main>
                  <section class="filter-area">
                    <input type="text" id="main-keyword" placeholder="搜索职位关键词" />
                    <button id="main-btn">搜索职位</button>
                  </section>
                  <div id="controlled-status">待搜索</div>
                </main>
                <script>
                  // 真实模拟 React/Vue 受控组件：
                  // 内部维护受控 state，只有真实键盘事件（Enter 确认）才会更新内部 state。
                  // 如果只是脚本直接修改 DOM value 而未完成键盘提交，点搜索发出的请求参数仍为空！
                  let reactStateKeyword = '';
                  const mainInput = document.getElementById('main-keyword');
                  mainInput.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                      reactStateKeyword = mainInput.value;
                      document.getElementById('controlled-status').innerText = '搜索已触发: ' + reactStateKeyword;
                    }
                  });
                  document.getElementById('main-btn').addEventListener('click', () => {
                    if (reactStateKeyword) {
                      document.getElementById('controlled-status').innerText = '搜索已触发: ' + reactStateKeyword;
                    } else {
                      document.getElementById('controlled-status').innerText = '未检测到关键词状态更新(受控组件脱节)';
                    }
                  });
                </script>
              </body>
            </html>
          `);
          return;
        }

        res.writeHead(404);
        res.end();
      });

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        serverPort = typeof addr === 'object' && addr ? addr.port : 3000;
        baseUrl = `http://127.0.0.1:${serverPort}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    // 关闭本地受控 HTTP 靶场服务
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('TC-PAGE-01 (原子导航与观察): 能执行 OPEN 动作并返回标准轻量语义快照', async () => {
    const input: GetJobPageInput = {
      action: 'OPEN',
      url: `${baseUrl}/portal`,
      timeoutMs: 15000,
    };

    const result = await getJobPage(input);


    expect(result.status, '打开页面必须返回 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    // 凭证与页面状态核验
    expect(result.pageRef, '必须分配有效的 pageRef 页面句柄').toBeTruthy();
    expect(result.title).toContain('校园招聘');
    expect(result.url).toContain('/portal');

    // 正文语义与元素列表核验
    expect(result.text).toContain('泡池未来科技');
    expect(result.text).toContain('AI Agent 核心研发工程师');
    expect(result.elements.length, '必须提取出页面可交互元素列表').toBeGreaterThan(0);

    // 查找特定可交互元素（如“实习生招聘”Tab 和搜索按钮）
    const internTab = result.elements.find((el) => el.label.includes('实习生招聘'));
    expect(internTab, '必须识别出实习生招聘 Tab').toBeDefined();
    expect(internTab!.elementRef).toBeTruthy();
    expect(internTab!.enabled).toBe(true);
  }, 20000);

  it('TC-PAGE-02 (被动感知): 能够通过 OBSERVE 动作在同一页面句柄上获取最新状态', async () => {
    // 1. 先开门
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/portal`,
      timeoutMs: 15000,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    // 2. 在相同 pageRef 上执行 OBSERVE
    const observeRes = await getJobPage({
      action: 'OBSERVE',
      pageRef: openRes.pageRef,
    });

    expect(observeRes.status).toBe('SUCCESS');
    if (observeRes.status !== 'SUCCESS') return;

    expect(observeRes.pageRef).toBe(openRes.pageRef);
    expect(observeRes.title).toBe(openRes.title);
    expect(observeRes.elements.length).toBe(openRes.elements.length);
  }, 20000);

  it('TC-PAGE-03 (推进探索): 能够执行 CLICK 动作切换 Tab 并反映内容更新', async () => {
    // 1. 打开页面
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/portal`,
      timeoutMs: 15000,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    // 2. 找到“实习生招聘”元素的 elementRef
    const internElement = openRes.elements.find((el) => el.label.includes('实习生招聘'));
    expect(internElement, '页面中必须存在实习生招聘元素').toBeDefined();

    // 3. 执行 CLICK 动作
    const clickRes = await getJobPage({
      action: 'CLICK',
      pageRef: openRes.pageRef,
      elementRef: internElement!.elementRef,
    });

    expect(clickRes.status).toBe('SUCCESS');
    if (clickRes.status !== 'SUCCESS') return;

    // 断言点击后页面内容已动态刷新为实习生相关列表
    expect(clickRes.text).toContain('实习生岗位列表');
    expect(clickRes.text).toContain('Agent 架构实习生');
  }, 20000);

  it('TC-PAGE-04 (条件输入): 能够执行 FILL 动作向搜索框填充关键词', async () => {
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/portal`,
      timeoutMs: 15000,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    // 找到输入框
    const inputElement = openRes.elements.find(
      (el) => el.role === 'textbox' || el.label.includes('关键词')
    );
    expect(inputElement, '必须定位到搜索输入框').toBeDefined();

    // 执行 FILL 填充关键词
    const fillRes = await getJobPage({
      action: 'FILL',
      pageRef: openRes.pageRef,
      elementRef: inputElement!.elementRef,
      value: '大模型 Agent',
    });

    expect(fillRes.status).toBe('SUCCESS');
    if (fillRes.status !== 'SUCCESS') return;

    // 点击搜索按钮触发事件
    const searchBtn = fillRes.elements.find((el) => el.label.includes('搜索职位'));
    expect(searchBtn).toBeDefined();

    const afterSearchRes = await getJobPage({
      action: 'CLICK',
      pageRef: fillRes.pageRef,
      elementRef: searchBtn!.elementRef,
    });

    expect(afterSearchRes.status).toBe('SUCCESS');
    if (afterSearchRes.status !== 'SUCCESS') return;
    expect(afterSearchRes.text).toContain('搜索关键词已触发: 大模型 Agent');
  }, 20000);

  it('TC-PAGE-05 (状态切换): 能够执行 SET_CHECKED 动作改变复选框勾选状态', async () => {
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/portal`,
      timeoutMs: 15000,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    // 找到复选框
    const checkboxElement = openRes.elements.find(
      (el) => el.role === 'checkbox' || el.label.includes('远程办公')
    );
    expect(checkboxElement, '必须定位到复选框').toBeDefined();

    // 切换为选中
    const checkedRes = await getJobPage({
      action: 'SET_CHECKED',
      pageRef: openRes.pageRef,
      elementRef: checkboxElement!.elementRef,
      checked: true,
    });

    expect(checkedRes.status).toBe('SUCCESS');
    if (checkedRes.status !== 'SUCCESS') return;
    expect(checkedRes.text).toContain('远程筛选状态: 已开启');
  }, 20000);

  it('TC-PAGE-06 (逆风接管): 遇到安全滑块挑战或403阻碍时，主动返回 NEED_TAKEOVER', async () => {
    const blockedRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/blocked-challenge`,
      timeoutMs: 15000,
    });

    expect(blockedRes.status, '遇到滑块拦截时必须返回 NEED_TAKEOVER').toBe('NEED_TAKEOVER');
    if (blockedRes.status !== 'NEED_TAKEOVER') return;

    expect(blockedRes.reason).toBe('SLIDER_CAPTCHA');
    expect(blockedRes.message).toBeTruthy();
  }, 20000);

  it('TC-PAGE-08 (同名搜索框语义区划): 页面中同名输入框能根据容器正确区分为 navigation 与 filter', async () => {
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/controlled-search`,
      timeoutMs: 15000,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    // 筛选出两个带有相同 placeholder 的输入框
    const inputs = openRes.elements.filter((el) => el.label === '搜索职位关键词' && el.role === 'textbox');
    expect(inputs.length, '页面中必须同时捕获顶栏与列表区的 2 个同名输入框').toBe(2);

    const navInput = inputs.find((el) => el.group === 'navigation');
    const filterInput = inputs.find((el) => el.group === 'filter');

    expect(navInput, '位于 header 导航容器中的输入框必须被识别为 navigation 分组').toBeDefined();
    expect(filterInput, '位于 main/filter 中的输入框必须被识别为 filter 分组').toBeDefined();
    expect(navInput!.elementRef).not.toBe(filterInput!.elementRef);
  }, 20000);

  it('TC-PAGE-09 (受控组件搜索框交互): FILL 能够向真实受控输入框准确写入内容并触发状态联动', async () => {
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/controlled-search`,
      timeoutMs: 15000,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    // 定位列表区的 filter 输入框
    const filterInput = openRes.elements.find(
      (el) => el.label === '搜索职位关键词' && el.group === 'filter'
    );
    expect(filterInput, '必须定位到列表过滤输入框').toBeDefined();

    // 执行 FILL 操作写入关键词
    const fillRes = await getJobPage({
      action: 'FILL',
      pageRef: openRes.pageRef,
      elementRef: filterInput!.elementRef,
      value: 'Agent',
    });
    expect(fillRes.status).toBe('SUCCESS');
    if (fillRes.status !== 'SUCCESS') return;

    // 定位列表搜索按钮并点击
    const searchBtn = fillRes.elements.find((el) => el.label === '搜索职位');
    expect(searchBtn, '必须定位到搜索职位按钮').toBeDefined();

    const clickRes = await getJobPage({
      action: 'CLICK',
      pageRef: fillRes.pageRef,
      elementRef: searchBtn!.elementRef,
    });
    expect(clickRes.status).toBe('SUCCESS');
    if (clickRes.status !== 'SUCCESS') return;

    // 断言搜索已成功被触发并携带了填入的关键词，严防受控组件状态脱节
    expect(clickRes.text).toContain('搜索已触发: Agent');
  }, 20000);
});

describe('exportJobs: 岗位数据导出执行测试集', () => {
  const testOutputDir = resolve(__dirname, 'output_test');

  const sampleJobs: RawDiscoveredJob[] = [
    {
      platformJobId: 'job-101',
      title: 'AI Agent 架构师',
      company: '泡池科技',
      location: '上海',
      salary: '35-50K',
      url: 'https://careers.paochi.example.com/jobs/101',
      rawSnippet: '负责多智能体协作与工具系统架构设计',
    },
    {
      platformJobId: 'job-102',
      title: '大模型算法专家',
      company: '泡池科技',
      location: '北京',
      salary: '40-65K',
      url: 'https://careers.paochi.example.com/jobs/102',
      rawSnippet: '负责模型微调、强化学习与评估体系建设',
    },
  ];

  beforeEach(() => {
    if (existsSync(testOutputDir)) {
      rmSync(testOutputDir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    if (existsSync(testOutputDir)) {
      rmSync(testOutputDir, { recursive: true, force: true });
    }
  });

  it('TC-EXP-01 (CSV 标准导出): 传入有效岗位数组，生成包含 UTF-8 BOM、表头与正确数据行的 CSV', async () => {
    const input: ExportJobsInput = {
      jobs: sampleJobs,
      format: 'csv',
      fileName: 'jobs.csv',
      exportDir: testOutputDir,
    };

    const result = await exportJobs(input);

    expect(result.status, '导出执行状态必须为 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.fileName).toBe('jobs.csv');
    expect(result.format).toBe('csv');
    expect(result.count).toBe(2);
    expect(existsSync(result.filePath), '导出的目标文件必须真实存在').toBe(true);

    const content = readFileSync(result.filePath, 'utf-8');
    // 必须包含 UTF-8 BOM，防止 Excel 打开乱码
    expect(content.charCodeAt(0)).toBe(0xfeff);

    const lines = content.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(lines.length, 'CSV 必须包含 1 行表头和 2 行数据').toBe(3);

    // 表头包含必要字段
    expect(lines[0]).toContain('platformJobId');
    expect(lines[0]).toContain('title');
    expect(lines[0]).toContain('company');

    // 数据行包含岗位内容
    expect(lines[1]).toContain('AI Agent 架构师');
    expect(lines[2]).toContain('大模型算法专家');
  });

  it('TC-EXP-02 (转义与设防): 字段含引号、逗号、反斜杠与换行符时，严格双引号转义包裹防破坏', async () => {
    const trickyJobs: RawDiscoveredJob[] = [
      {
        platformJobId: 'job-tricky-1',
        title: '全栈开发, "专家" 级别',
        company: '测试, \\特殊/ 科技',
        location: '广州',
        salary: '20K-30K',
        rawSnippet: '第一行说明\n第二行包含 "引号" 与 , 逗号\r\n第三行',
      },
    ];

    const input: ExportJobsInput = {
      jobs: trickyJobs,
      format: 'csv',
      fileName: 'tricky.csv',
      exportDir: testOutputDir,
    };

    const result = await exportJobs(input);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    const content = readFileSync(result.filePath, 'utf-8');
    // 引号必须双重转义 ("" 替代 ")
    expect(content).toContain('""专家""');
    // 换行必须转义或保持在合法单元格内
    expect(content).toContain('job-tricky-1');
  });

  it('TC-EXP-03 (JSON 格式落盘): 传入 format: json 时，生成结构化 JSON 且可等价反序列化', async () => {
    const input: ExportJobsInput = {
      jobs: sampleJobs,
      format: 'json',
      fileName: 'jobs.json',
      exportDir: testOutputDir,
    };

    const result = await exportJobs(input);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.format).toBe('json');
    expect(result.count).toBe(2);

    const content = readFileSync(result.filePath, 'utf-8');
    const parsed = JSON.parse(content);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].platformJobId).toBe('job-101');
    expect(parsed[1].platformJobId).toBe('job-102');
  });

  it('TC-EXP-04 (递归目录创建): 目标目录不存在时自动递归创建', async () => {
    const nestedDir = resolve(testOutputDir, 'deeply', 'nested', 'path');
    const input: ExportJobsInput = {
      jobs: sampleJobs,
      format: 'csv',
      fileName: 'nested.csv',
      exportDir: nestedDir,
    };

    const result = await exportJobs(input);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(existsSync(result.filePath)).toBe(true);
  });

  it('TC-EXP-05 (空岗位边界容错): 传入空数组 jobs 时安全落盘，count 为 0 不崩溃', async () => {
    const input: ExportJobsInput = {
      jobs: [],
      format: 'csv',
      fileName: 'empty.csv',
      exportDir: testOutputDir,
    };

    const result = await exportJobs(input);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.count).toBe(0);
    expect(existsSync(result.filePath)).toBe(true);
  });

  it('TC-EXP-06 (文件系统失败回执): 非法路径或写入失败时返回 FAILED 结构，绝不抛出未捕获异常', async () => {
    // 传递非法文件名（在 Windows/Linux 上引起路径错误）
    const input: ExportJobsInput = {
      jobs: sampleJobs,
      format: 'csv',
      fileName: '',
      outputPath: 'http://invalid/path/test.csv',
    };

    // 不能抛出 uncaught exception，必须受控返回 FAILED
    const result = await exportJobs(input);
    expect(result.status).toBe('FAILED');
    if (result.status !== 'FAILED') return;
    expect(result.error).toBeTruthy();
  });
});

describe('webSearch: 网页搜索引擎检索驱动 (Serper API) 测试集', () => {
  const originalFetch = globalThis.fetch;
  const originalEnvKey = process.env.SERPER_API_KEY;

  beforeEach(() => {
    process.env.SERPER_API_KEY = 'test-serper-key-12345';
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env.SERPER_API_KEY = originalEnvKey;
    vi.restoreAllMocks();
  });

  it('TC-SERPER-01 (标准结果转换与 URL 规范化): 能够正确将 Serper organic 列表转换为标准 SUCCESS 结构并清洗链接', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        searchParameters: { q: 'vivo 校招', num: 10 },
        organic: [
          {
            title: 'vivo 校园招聘官网',
            link: 'https://hr-campus.vivo.com/campus?utm=google#home',
            snippet: '欢迎加入 vivo 校园招聘，探索未来科技。',
            position: 1,
          },
          {
            title: 'vivo 实习生招聘职位列表',
            link: 'https://hr-campus.vivo.com/intern',
            snippet: '寻找热爱 AI 探索的年轻力量。',
            position: 2,
          },
        ],
      }),
    });

    const res = await webSearch({ query: 'vivo 校招', limit: 10 });
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    expect(res.query).toBe('vivo 校招');
    expect(res.results).toHaveLength(2);
    expect(res.results[0].title).toBe('vivo 校园招聘官网');
    // 验证 HTTPS URL 已经过标准化清洗 (移除 fragment 等)
    expect(res.results[0].url).toContain('https://hr-campus.vivo.com/campus');
    expect(res.results[0].snippet).toBe('欢迎加入 vivo 校园招聘，探索未来科技。');
    expect(webSearchOutputSchema.safeParse(res).success).toBe(true);

    // 断言向 Serper 发送的标准 HTTP 请求头与 Payload
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://google.serper.dev/search',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'X-API-KEY': 'test-serper-key-12345',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ q: 'vivo 校招', num: 10 }),
      })
    );
  });

  it('TC-SERPER-02 (AnswerBox 问答精选卡片融合): 存在 answerBox 时将其置顶包含在结果列表中', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        searchParameters: { q: 'vivo 2026 校招启动时间' },
        answerBox: {
          title: 'vivo 校园招聘常见问答',
          link: 'https://hr-campus.vivo.com/faq',
          snippet: 'vivo 2026 届秋季校园招聘已于 8 月初正式启动。',
        },
        organic: [
          {
            title: 'vivo 校园招聘主页',
            link: 'https://hr-campus.vivo.com/portal',
            snippet: '主页列表',
            position: 1,
          },
        ],
      }),
    });

    const res = await webSearch({ query: 'vivo 2026 校招启动时间' });
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    expect(res.results.length).toBeGreaterThanOrEqual(1);
    expect(res.results[0].title).toBe('vivo 校园招聘常见问答');
    expect(res.results[0].url).toBe('https://hr-campus.vivo.com/faq');
    expect(webSearchOutputSchema.safeParse(res).success).toBe(true);
  });

  it('TC-SERPER-03 (空结果集安全回执): Serper 返回 organic 空数组时安全交付，不抛出异常', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        searchParameters: { q: '极其罕见无结果搜索词-xyz-987' },
        organic: [],
      }),
    });

    const res = await webSearch({ query: '极其罕见无结果搜索词-xyz-987' });
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    expect(res.results).toEqual([]);
    expect(res.total).toBe(0);
    expect(webSearchOutputSchema.safeParse(res).success).toBe(true);
  });

  it('TC-SERPER-04 (脏数据容错与非 HTTPS 拦截): 过滤非 HTTPS 明文链接，对缺省 snippet 自动兜底', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        searchParameters: { q: '混合脏数据检索' },
        organic: [
          {
            title: '合法 HTTPS 页面',
            link: 'https://secure.example.com/jobs',
            // 缺少 snippet 字段
          },
          {
            title: '非法 HTTP 不安全明文页面',
            link: 'http://insecure.example.com/apply',
            snippet: '明文传输',
          },
        ],
      }),
    });

    const res = await webSearch({ query: '混合脏数据检索' });
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    // 非 HTTPS 链接必须被过滤剔除
    expect(res.results).toHaveLength(1);
    expect(res.results[0].title).toBe('合法 HTTPS 页面');
    expect(res.results[0].snippet).toBe('');
    expect(webSearchOutputSchema.safeParse(res).success).toBe(true);
  });

  it('TC-SERPER-05 (凭证失效结构化回执): API Key 缺失或无效时返回 FAILED 结构，绝不抛出未捕获异常', async () => {
    // 场景 A: 环境变量未配置 API Key
    delete process.env.SERPER_API_KEY;
    const resNoKey = await webSearch({ query: '未配置密钥测试' });
    expect(resNoKey.status).toBe('FAILED');
    if (resNoKey.status === 'FAILED') {
      expect(resNoKey.error).toContain('SERPER_API_KEY');
    }

    // 场景 B: Serper 返回 401 Unauthorized
    process.env.SERPER_API_KEY = 'invalid-key';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      json: async () => ({ message: 'Unauthorized' }),
    });

    const res401 = await webSearch({ query: '无效密钥测试' });
    expect(res401.status).toBe('FAILED');
    if (res401.status === 'FAILED') {
      expect(res401.error).toContain('401');
    }
  });

  it('TC-SERPER-06 (配额耗尽与限流鉴别): Serper 返回 429 时准确返回 FAILED 结构化状态', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      json: async () => ({ message: 'Not enough credits' }),
    });

    const res = await webSearch({ query: '超额测试' });
    expect(res.status).toBe('FAILED');
    if (res.status === 'FAILED') {
      expect(res.error).toContain('429');
    }
  });

  it('TC-SERPER-07 (网络超时熔断): 请求超时触发 AbortSignal 时安全返回 TIMED_OUT 状态', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new DOMException('The operation was aborted', 'AbortError'));

    const res = await webSearch({ query: '超时测试' });
    expect(res.status).toBe('TIMED_OUT');
    if (res.status === 'TIMED_OUT') {
      expect(res.error).toBeTruthy();
    }
  });

  it('TC-SERPER-08 (上游网关故障): Serper 返回 500/503 或网络崩溃时受控返回 FAILED', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      json: async () => ({ message: 'Service Unavailable' }),
    });

    const res = await webSearch({ query: '服务故障测试' });
    expect(res.status).toBe('FAILED');
    if (res.status === 'FAILED') {
      expect(res.error).toContain('503');
    }
  });
});
