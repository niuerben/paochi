import { createServer, type Server } from 'node:http';
import { chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NetworkInterceptionInput } from '@paochi/contracts';
import { JobSearchPort } from '../src/browser.js';

describe('JobSearchPort: 浏览器网络请求窃听与接管测试集 (四大守门人)', () => {
  let driver: JobSearchPort;
  let server: Server;
  let serverPort: number;
  let baseUrl: string;

  beforeAll(async () => {
    // 启动本地受控 HTTP 靶场服务，模拟各类 SPA 页面与 API 行为
    await new Promise<void>((resolve) => {
      server = createServer((req, res) => {
        const url = new URL(req.url || '/', `http://localhost:${serverPort}`);

        // 1. 顺风局页面：静态 HTML 挂载 SPA，随后拉取 /api/jobs/list
        if (url.pathname === '/spa-standard') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>SPA Standard</title></head>
              <body>
                <div id="app">Loading SPA...</div>
                <script>
                  setTimeout(() => {
                    fetch('/api/jobs/list', {
                      method: 'GET',
                      headers: { 'Accept': 'application/json' }
                    })
                    .then(r => r.json())
                    .then(data => {
                      document.getElementById('app').innerText = 'Loaded: ' + data.jobs.length;
                    });
                  }, 150);
                </script>
              </body>
            </html>
          `);
          return;
        }

        // 顺风局目标 API：/api/jobs/list
        if (url.pathname === '/api/jobs/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            code: 0,
            jobs: [
              { id: 'job-1', title: '全栈工程师', salary: '25-35K', company: '泡池科技' },
              { id: 'job-2', title: '大模型应用架构师', salary: '40-60K', company: '泡池智能' }
            ]
          }));
          return;
        }

        // 2. 翻山局页面：仅在用户触发向下滚动时才发起 /api/jobs/page2
        if (url.pathname === '/spa-scroll') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head>
                <title>SPA Scroll</title>
                <style>
                  body { height: 2500px; margin: 0; padding: 20px; }
                  #footer { margin-top: 2200px; }
                </style>
              </head>
              <body>
                <div>顶部首屏内容</div>
                <div id="footer">底部内容</div>
                <script>
                  let requested = false;
                  window.addEventListener('scroll', () => {
                    if (!requested && (window.innerHeight + window.scrollY) >= 1500) {
                      requested = true;
                      fetch('/api/jobs/page2', { method: 'POST', body: JSON.stringify({ page: 2 }) })
                        .then(r => r.json())
                        .then(data => {
                          document.getElementById('footer').innerText = 'Page2 Loaded';
                        });
                    }
                  });
                </script>
              </body>
            </html>
          `);
          return;
        }

        // 翻山局滚动触发 API：/api/jobs/page2
        if (url.pathname === '/api/jobs/page2') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            page: 2,
            records: [{ id: 'job-scroll-99', title: '滚动加载的岗位' }]
          }));
          return;
        }

        // 3. 逆风局页面：遭遇扫码登录或安全滑块挑战
        if (url.pathname === '/spa-blocked-qr') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>Login Required</title></head>
              <body>
                <div id="qr-modal">请使用微信或手机 App 扫码登录</div>
                <script>
                  fetch('/api/security/challenge', { method: 'POST' })
                    .then(r => r.json());
                </script>
              </body>
            </html>
          `);
          return;
        }

        // 逆风局被拦截响应：返回明确的风控阻碍或 403 / 扫码标记
        if (url.pathname === '/api/security/challenge') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            code: 403,
            error: 'QR_LOGIN_REQUIRED',
            takeoverUrl: 'https://security.example.com/login/qrcode'
          }));
          return;
        }

        // 默认兜底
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

    // 实例化被测模块：类名严格与接口保持同名 JobSearchPort
    driver = new JobSearchPort();
  });

  afterAll(async () => {
    // 浏览器资源的关闭完全由模块函数内部保证，外部测试仅需关闭本地 HTTP 靶场服务
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('TC-INTERCEPT-01 (守门人 1·顺风局): 能自主拉起浏览器并在 SPA 导航中窃听目标 API 载荷', async () => {
    const input: NetworkInterceptionInput = {
      targetUrl: `${baseUrl}/spa-standard`,
      urlPattern: 'api/jobs/list',
      method: 'GET',
      timeoutMs: 15000,
      postExtractAction: 'WAIT_ONLY',
      headless: true,
      channel: 'chrome',
    };

    const result = await driver.interceptNetworkJobs(input);

    // 坚硬断言：绝不使用 if 掩盖失败
    expect(result.status, '窃听状态必须为 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.httpStatus).toBe(200);
    expect(result.interceptedUrl).toContain('/api/jobs/list');
    const payload = result.payload as { code: number; jobs: Array<{ id: string; title: string }> };
    expect(payload.code).toBe(0);
    expect(payload.jobs).toHaveLength(2);
    expect(payload.jobs[0].title).toBe('全栈工程师');
  }, 20000);

  it('TC-INTERCEPT-02 (守门人 2·翻山局): 针对懒加载页面，能执行向下滚动并成功激发出目标响应', async () => {
    const input: NetworkInterceptionInput = {
      targetUrl: `${baseUrl}/spa-scroll`,
      urlPattern: 'api/jobs/page2',
      method: 'POST',
      timeoutMs: 15000,
      postExtractAction: 'SCROLL_DOWN',
      headless: true,
      channel: 'chrome',
    };

    const result = await driver.interceptNetworkJobs(input);

    expect(result.status, '滚动触发后窃听状态必须为 SUCCESS').toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;

    expect(result.httpStatus).toBe(200);
    expect(result.interceptedUrl).toContain('/api/jobs/page2');
    const payload = result.payload as { page: number; records: Array<{ id: string; title: string }> };
    expect(payload.page).toBe(2);
    expect(payload.records[0].id).toBe('job-scroll-99');
  }, 20000);

  it('TC-INTERCEPT-03 (守门人 3·逆风局): 遭遇安全挑战、403 或扫码阻碍时，主动报告 NEED_TAKEOVER', async () => {
    const input: NetworkInterceptionInput = {
      targetUrl: `${baseUrl}/spa-blocked-qr`,
      urlPattern: 'security/challenge',
      method: 'POST',
      timeoutMs: 15000,
      postExtractAction: 'WAIT_ONLY',
      headless: true,
      channel: 'chrome',
    };

    const result = await driver.interceptNetworkJobs(input);

    // 驱动不得抛出未捕获异常，必须映射为 NEED_TAKEOVER
    expect(result.status, '遇到风控与扫码时必须上报 NEED_TAKEOVER').toBe('NEED_TAKEOVER');
    if (result.status !== 'NEED_TAKEOVER') return;

    expect(result.reason).toBe('QR_LOGIN_REQUIRED');
    expect(result.message).toBeTruthy();
    expect(result.takeoverUrl).toContain('security.example.com');
  }, 20000);

  it('TC-INTERCEPT-04 (守门人 4·耐力局): 目标接口未触发时，在指定超时内安全熔断，返回 TIMED_OUT', async () => {
    const input: NetworkInterceptionInput = {
      targetUrl: `${baseUrl}/spa-standard`,
      urlPattern: 'api/non-existent-endpoint', // 页面绝不会发起的幽灵接口
      method: 'GET',
      timeoutMs: 1500, // 设定 1.5 秒快速熔断
      postExtractAction: 'WAIT_ONLY',
      headless: true,
      channel: 'chrome',
    };

    const result = await driver.interceptNetworkJobs(input);

    expect(result.status, '超时后必须返回 TIMED_OUT 且不挂起进程').toBe('TIMED_OUT');
    if (result.status !== 'TIMED_OUT') return;

    expect(result.error).toBeTruthy();
  }, 10000);

  it('TC-INTERCEPT-05 (会话隔离守门人): 连续多次调用时，各 Page 生命周期独立，旧监听器不得串扰', async () => {
    // 连续两次针对不同页面的调用，验证不会因为复用同一 Page 导致事件监听泄漏
    const firstCall: NetworkInterceptionInput = {
      targetUrl: `${baseUrl}/spa-standard`,
      urlPattern: 'api/jobs/list',
      method: 'GET',
      timeoutMs: 10000,
      postExtractAction: 'WAIT_ONLY',
      headless: true,
      channel: 'chrome',
    };

    const secondCall: NetworkInterceptionInput = {
      targetUrl: `${baseUrl}/spa-standard`,
      urlPattern: 'api/jobs/list',
      method: 'GET',
      timeoutMs: 10000,
      postExtractAction: 'WAIT_ONLY',
      headless: true,
      channel: 'chrome',
    };

    const res1 = await driver.interceptNetworkJobs(firstCall);
    const res2 = await driver.interceptNetworkJobs(secondCall);

    expect(res1.status).toBe('SUCCESS');
    expect(res2.status).toBe('SUCCESS');
  }, 25000);

  it('TC-INTERCEPT-06 (生命周期自闭环守门人): 无论调用成功还是超时，底层浏览器或上下文资源必须在内部被可靠释放', async () => {
    // 监听 chromium.launch 与 chromium.launchPersistentContext 返回的资源关闭动作
    // 无论源码使用 Browser 还是 PersistentContext，均必须在方法执行结束或熔断时自闭环释放
    const originalLaunch = chromium.launch.bind(chromium);
    const originalLaunchPersistentContext = chromium.launchPersistentContext.bind(chromium);
    let capturedCloseCallCount = 0;

    const launchSpy = vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
      const browser = await originalLaunch(options);
      const originalBrowserClose = browser.close.bind(browser);
      vi.spyOn(browser, 'close').mockImplementation(async () => {
        capturedCloseCallCount += 1;
        return originalBrowserClose();
      });
      return browser;
    });

    const persistentSpy = vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (userDataDir, options) => {
      const context = await originalLaunchPersistentContext(userDataDir, options);
      const originalContextClose = context.close.bind(context);
      vi.spyOn(context, 'close').mockImplementation(async () => {
        capturedCloseCallCount += 1;
        return originalContextClose();
      });
      return context;
    });

    try {
      // 1. 验证常规调用完成后的资源释放
      const normalInput: NetworkInterceptionInput = {
        targetUrl: `${baseUrl}/spa-standard`,
        urlPattern: 'api/jobs/list',
        method: 'GET',
        timeoutMs: 10000,
        postExtractAction: 'WAIT_ONLY',
        headless: true,
        channel: 'chrome',
      };
      const res = await driver.interceptNetworkJobs(normalInput);
      expect(res.status).toBe('SUCCESS');
      expect(capturedCloseCallCount, '正常执行结束后必须在内部调用 close() 释放浏览器资源').toBeGreaterThanOrEqual(1);

      // 2. 验证异常/超时熔断分支的资源释放
      const prevCloseCount = capturedCloseCallCount;
      const timeoutInput: NetworkInterceptionInput = {
        targetUrl: `${baseUrl}/spa-standard`,
        urlPattern: 'api/ghost-endpoint',
        method: 'GET',
        timeoutMs: 1200,
        postExtractAction: 'WAIT_ONLY',
        headless: true,
        channel: 'chrome',
      };
      const timeoutRes = await driver.interceptNetworkJobs(timeoutInput);
      expect(timeoutRes.status).toBe('TIMED_OUT');
      expect(
        capturedCloseCallCount,
        '超时熔断后亦必须在 finally 中主动调用 close() 释放资源'
      ).toBeGreaterThan(prevCloseCount);
    } finally {
      launchSpy.mockRestore();
      persistentSpy.mockRestore();
    }
  }, 30000);
});
