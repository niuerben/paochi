import { chromium, type Browser, type BrowserContext, type Page, type Response } from 'playwright-core';
import {
  networkInterceptionInputSchema,
  networkInterceptionOutputSchema,
  type NetworkInterceptionInput,
  type NetworkInterceptionOutput,
} from '@paochi/contracts';

export class JobSearchPort {
  async interceptNetworkJobs(input: NetworkInterceptionInput): Promise<NetworkInterceptionOutput> {
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    let page: Page | undefined;
    let deadline = 0;
    let waiting: Promise<{ response?: Response; error?: unknown }> | undefined;
    try {
      // 本地 HTTP 靶场由测试规范明确要求；公网地址仍执行 HTTPS 契约。
      const target = new URL(input.targetUrl);
      const loopback = target.protocol === 'http:' && !target.username && !target.password &&
        ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
      const validationUrl = new URL(target);
      if (loopback) validationUrl.protocol = 'https:';
      const options = networkInterceptionInputSchema.parse({ ...input, targetUrl: validationUrl.href });
      options.targetUrl = target.href;
      deadline = Date.now() + options.timeoutMs;
      let pattern: RegExp | undefined;
      let patternError = false;
      try {
        pattern = new RegExp(options.urlPattern);
      } catch {
        patternError = true;
      }
      browser = await chromium.launch({
        channel: options.channel, headless: options.headless, timeout: options.timeoutMs,
      });
      context = await browser.newContext();
      page = await context.newPage();
      const remaining = () => Math.max(1, deadline - Date.now());
      let settled = false;
      waiting = page.waitForResponse((response) => {
        const request = response.request();
        return ['xhr', 'fetch'].includes(request.resourceType()) &&
          request.method() === options.method &&
          (response.url().includes(options.urlPattern) || Boolean(pattern?.test(response.url())));
      }, { timeout: remaining() }).then(
        (response) => { settled = true; return { response }; },
        (error: unknown) => { settled = true; return { error }; },
      );

      const navigation = await page.goto(options.targetUrl, {
        waitUntil: 'domcontentloaded', timeout: remaining(),
      });
      let takeover = await this.detectTakeover(page, navigation?.status() === 403, navigation ?? undefined);
      if (takeover) return takeover;

      if (options.postExtractAction === 'SCROLL_DOWN') {
        for (let count = 0; count < 8 && !settled && Date.now() < deadline; count++) {
          await page.mouse.wheel(0, 1_200);
          await Promise.race([waiting, new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, remaining())))]);
          takeover = await this.detectTakeover(page);
          if (takeover) return takeover;
        }
      }

      while (!settled && Date.now() < deadline) {
        await Promise.race([waiting, new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, remaining())))]);
        takeover = await this.detectTakeover(page);
        if (takeover) return takeover;
      }
      const captured = await waiting;
      if (!captured.response) {
        takeover = await this.detectTakeover(page);
        if (takeover) return takeover;
        if (patternError) return this.result({ status: 'FAILED', error: 'URL_PATTERN_INVALID' });
        if (captured.error instanceof Error && captured.error.name !== 'TimeoutError') throw captured.error;
        return this.result({ status: 'TIMED_OUT', error: '目标网络响应等待超时。' });
      }
      const response = captured.response;
      if (response.status() === 403) {
        return (await this.detectTakeover(page, true, response))!;
      }
      if (response.status() >= 400) {
        return this.result({ status: 'FAILED', error: `HTTP_${response.status()}` });
      }
      const payload = await this.readPayload(response, deadline - Date.now());
      return this.result({
        status: 'SUCCESS', interceptedUrl: response.url(), httpStatus: response.status(), payload,
      });
    } catch (error) {
      if (page && !page.isClosed()) {
        try {
          const takeover = await this.detectTakeover(page);
          if (takeover) return takeover;
        } catch { /* 页面已关闭或导航失败时保留原始错误。 */ }
      }
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return this.result({
        status: timedOut ? 'TIMED_OUT' : 'FAILED',
        error: error instanceof Error ? error.message : '浏览器响应捕获失败。',
      });
    } finally {
      if (context) {
        try { await context.close(); } catch { /* 清理失败不覆盖捕获结果。 */ }
      }
      if (browser) {
        try { await browser.close(); } catch { /* 清理失败不覆盖捕获结果。 */ }
      }
      // 关闭页面会终止 waitForResponse；所有拒绝已在注册监听时转换为结果。
      if (waiting) await waiting;
    }
  }

  private async detectTakeover(page: Page, forbidden = false, response?: Response): Promise<NetworkInterceptionOutput | undefined> {
    // 重定向或 SPA 切换时 body 可能短暂不存在，不能将观察超时当成捕获超时。
    let text = '';
    try {
      text = Array.from(await page.locator('body').innerText({ timeout: 250 })).slice(0, 10_000).join('');
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
    }
    let responseUrl: string | undefined;
    if (forbidden && response) {
      const location = response.headers()['location'];
      if (location) responseUrl = new URL(location, response.url()).href;
      try {
        const payload = await this.readPayload(response, 250);
        if (payload && typeof payload === 'object') {
          for (const [key, value] of Object.entries(payload)) {
            if (typeof value !== 'string') continue;
            text += `\n${key}: ${value}`;
            if (/^(redirectUrl|redirect|verificationUrl|takeoverUrl|url)$/i.test(key)) {
              const candidate = new URL(value, response.url());
              if (['http:', 'https:'].includes(candidate.protocol)) responseUrl = candidate.href;
            }
          }
        }
      } catch { /* 403 的非 JSON 页面仍由 DOM 观察和 HTTP 状态判定。 */ }
    }
    let reason: 'QR_LOGIN_REQUIRED' | 'SLIDER_CAPTCHA' | 'SMS_VERIFICATION' | 'SECURITY_CHECK' | undefined;
    if (/扫码|二维码|qr[ _-]?code|scan.{0,30}(qr|code)|qr.{0,20}(login|sign in)/i.test(text)) {
      reason = 'QR_LOGIN_REQUIRED';
    } else if (/拖动.{0,20}(滑块|验证)|滑块验证|滑动验证|slide.{0,20}(verify|verification)|slider captcha/i.test(text)) {
      reason = 'SLIDER_CAPTCHA';
    } else if (/短信验证|短信验证码|sms verification|短信接码/i.test(text)) {
      reason = 'SMS_VERIFICATION';
    } else if (forbidden || /安全验证|安全检查|访问受限|访问异常|验证您是真人|security check|verify you are human|access denied|captcha/i.test(text)) {
      reason = 'SECURITY_CHECK';
    }
    let takeoverUrl = responseUrl ?? page.url();
    if (reason) {
      const links = page.getByRole('link', { name: /扫码|登录|验证|login|verification/i });
      if (await links.count() > 0) {
        const href = await links.first().getAttribute('href');
        if (href) {
          const linkedUrl = new URL(href, takeoverUrl);
          if (['http:', 'https:'].includes(linkedUrl.protocol)) takeoverUrl = linkedUrl.href;
        }
      }
    }
    return reason ? this.result({
      status: 'NEED_TAKEOVER', reason,
      message: '页面需要人工完成登录或验证。', takeoverUrl,
    }) : undefined;
  }

  private result(value: NetworkInterceptionOutput): NetworkInterceptionOutput {
    return networkInterceptionOutputSchema.parse(value);
  }

  private async readPayload(response: Response, timeoutMs: number): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('网络响应体读取超时。');
        error.name = 'TimeoutError';
        reject(error);
      }, Math.max(0, timeoutMs));
    });
    try {
      return await Promise.race([response.json(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
