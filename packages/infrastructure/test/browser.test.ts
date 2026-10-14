import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GetJobPageInput } from '@paochi/contracts';
import { getJobPage } from '../src/browser.js';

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
});
