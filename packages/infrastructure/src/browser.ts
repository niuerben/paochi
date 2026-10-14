import { chromium, type Browser, type BrowserContext, type Page, type Response } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import {
  networkInterceptionInputSchema,
  networkInterceptionOutputSchema,
  type NetworkInterceptionInput,
  type NetworkInterceptionOutput,
} from '@paochi/contracts';

export class JobSearchPort {
  async interceptNetworkJobs_dev(
    input: NetworkInterceptionInput,
    options?: { exportDir?: string; fileName?: string },
  ): Promise<NetworkInterceptionOutput> {
    const result = await this.interceptNetworkJobs(input);
    if (result.status !== 'SUCCESS') return result;
    try {
      const fileName = options?.fileName ?? 'oppo.csv';
      if (!fileName || basename(fileName) !== fileName || !/\.csv$/i.test(fileName)) {
        throw new Error('导出文件名必须是不含目录的 CSV 文件名。');
      }
      const exportDir = resolve(options?.exportDir ?? 'packages/infrastructure/test/smoke/dev_result');
      const rows = (this.findJobList(result.payload)?.rows ?? [result.payload]).map((value): Record<string, unknown> =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value)) : { payload: value },
      );
      const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
      const cell = (value: unknown): string => {
        const text = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
        return `"${text.replace(/\\/g, '\\\\').replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, '\\n').replace(/"/g, '""')}"`;
      };
      const csv = [columns.map(cell).join(','), ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(','),
      )].join('\r\n');
      await mkdir(exportDir, { recursive: true });
      await writeFile(resolve(exportDir, fileName), `\uFEFF${csv}\r\n`, 'utf8');
      return result;
    } catch (error) {
      return this.result({
        status: 'FAILED', error: error instanceof Error ? error.message : '开发者模式 CSV 导出失败。',
      });
    }
  }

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
      const matches = (response: Response) => {
        const request = response.request();
        return ['xhr', 'fetch'].includes(request.resourceType()) &&
          request.method() === options.method &&
          (response.url().includes(options.urlPattern) || Boolean(pattern?.test(response.url())));
      };
      const listen = () => {
        settled = false;
        return page!.waitForResponse(matches, { timeout: remaining() }).then(
          (response) => { settled = true; return { response }; },
          (error: unknown) => { settled = true; return { error }; },
        );
      };
      const navigationResponses: Response[] = [];
      const observeNavigation = (response: Response) => {
        if (matches(response)) navigationResponses.push(response);
      };
      if (options.postExtractAction === 'PAGINATE_ALL') page.on('response', observeNavigation);
      waiting = listen();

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
      let response = captured.response;
      if (options.postExtractAction === 'PAGINATE_ALL') {
        // SPA 可能先请求未筛选列表，再应用地址中的筛选条件。
        // 等导航请求稳定后，以页面实际展示的最后一份列表作为分页起点。
        await page.waitForLoadState('networkidle', { timeout: remaining() });
        response = navigationResponses.at(-1) ?? response;
        page.off('response', observeNavigation);
        const pageSize = page.locator('.el-pagination__sizes .el-select').filter({ visible: true }).first();
        if (await pageSize.count() > 0) {
          await page.mouse.wheel(0, 100_000);
          await pageSize.click({ timeout: remaining() });
          const choices = page.locator('.el-select-dropdown__item').filter({ visible: true });
          await choices.first().waitFor({ state: 'visible', timeout: remaining() });
          const fifty = choices.filter({ hasText: /^\s*50\s*条\s*\/\s*页\s*$/ }).first();
          if (await fifty.count() > 0) {
            waiting = listen();
            await fifty.click({ timeout: remaining() });
            while (!settled && Date.now() < deadline) {
              await Promise.race([waiting, new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, remaining())))]);
              takeover = await this.detectTakeover(page);
              if (takeover) return takeover;
            }
            const resized = await waiting;
            if (!resized.response) {
              if (resized.error) throw resized.error;
              return this.result({ status: 'TIMED_OUT', error: '切换每页数量后等待响应超时。' });
            }
            response = resized.response;
            await page.waitForLoadState('networkidle', { timeout: remaining() });
          } else {
            await page.keyboard.press('Escape');
          }
        }
      }
      if (response.status() === 403) {
        return (await this.detectTakeover(page, true, response))!;
      }
      if (response.status() >= 400) {
        return this.result({ status: 'FAILED', error: `HTTP_${response.status()}` });
      }
      let payload = await this.readPayload(response, deadline - Date.now());
      if (options.postExtractAction === 'PAGINATE_ALL') {
        const first = this.findJobList(payload);
        if (!first) return this.result({ status: 'FAILED', error: 'PAGINATION_JOB_LIST_NOT_FOUND' });
        const rows: unknown[] = [];
        const seen = new Set<string>();
        const append = (records: unknown[]) => {
          for (const record of records) {
            let key = JSON.stringify(record);
            if (record && typeof record === 'object') {
              for (const id of ['idRecruitPosition', 'platformJobId', 'idProjPosition', 'JobAdId', 'Id', 'id']) {
                const value = Reflect.get(record, id);
                if ((typeof value === 'string' && value.trim()) || typeof value === 'number') {
                  key = `${id}:${value}`;
                  break;
                }
              }
            }
            if (!seen.has(key)) { seen.add(key); rows.push(record); }
          }
        };
        append(first.rows);
        let pageCount = 1;
        for (;;) {
          if (Date.now() >= deadline) {
            return this.result({ status: 'TIMED_OUT', error: '分页采集未完成，已达到总超时。' });
          }
          takeover = await this.detectTakeover(page);
          if (takeover) return takeover;
          if (first.total !== undefined && rows.length >= first.total) {
            if (rows.length !== first.total) {
              return this.result({ status: 'FAILED', error: 'PAGINATION_TOTAL_MISMATCH' });
            }
            break;
          }
          const next = (options.paginationSelector
            ? page.locator(options.paginationSelector)
            : page.locator('.ant-pagination-next, .el-pagination .btn-next, [aria-label="Next Page"], [aria-label="下一页"]')
              .or(page.getByRole('button', { name: /^(下一页|下页|next(?: page)?)$/i }))
          ).filter({ visible: true }).first();
          const hasNext = await next.count() > 0;
          if (hasNext) {
            const disabled = await next.isDisabled() || await next.getAttribute('aria-disabled') === 'true' ||
              await next.getAttribute('disabled') !== null ||
              /(?:^|\s)(disabled|is-disabled|ant-pagination-disabled)(?:\s|$)/.test(await next.getAttribute('class') ?? '');
            if (disabled) {
              if (first.total !== undefined && rows.length !== first.total) {
                return this.result({ status: 'FAILED', error: `PAGINATION_INCOMPLETE: ${rows.length}/${first.total}` });
              }
              break;
            }
          } else if (options.paginationSelector || first.total === undefined) {
            return this.result({ status: 'FAILED', error: 'PAGINATION_CONTROL_NOT_FOUND' });
          }
          if (pageCount >= options.maxPages) {
            return this.result({ status: 'FAILED', error: `PAGINATION_MAX_PAGES_REACHED: ${pageCount}` });
          }
          // 无分页按钮的列表可由滚动触发加载；滚动和点击都必须先注册监听。
          waiting = listen();
          await page.mouse.wheel(0, 100_000);
          if (hasNext) await next.click({ timeout: remaining() });
          while (!settled && Date.now() < deadline) {
            await Promise.race([waiting, new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, remaining())))]);
            takeover = await this.detectTakeover(page);
            if (takeover) return takeover;
          }
          const capturedPage = await waiting;
          if (!capturedPage.response) {
            if (capturedPage.error) throw capturedPage.error;
            return this.result({ status: 'TIMED_OUT', error: '下一页网络响应等待超时。' });
          }
          if (capturedPage.response.status() === 403) {
            return (await this.detectTakeover(page, true, capturedPage.response))!;
          }
          if (capturedPage.response.status() >= 400) {
            return this.result({ status: 'FAILED', error: `HTTP_${capturedPage.response.status()}` });
          }
          const nextPayload = await this.readPayload(capturedPage.response, deadline - Date.now());
          await page.waitForLoadState('networkidle', { timeout: remaining() });
          const nextList = this.findJobList(nextPayload);
          if (!nextList || JSON.stringify(nextList.path) !== JSON.stringify(first.path)) {
            return this.result({ status: 'FAILED', error: 'PAGINATION_JOB_LIST_CHANGED' });
          }
          if (first.total !== undefined && nextList.total !== first.total) {
            return this.result({ status: 'FAILED', error: 'PAGINATION_TOTAL_CHANGED' });
          }
          const previousCount = rows.length;
          append(nextList.rows);
          if (rows.length === previousCount) {
            return this.result({ status: 'FAILED', error: 'PAGINATION_NO_PROGRESS' });
          }
          pageCount++;
        }
        // 保留首份响应的外层结构与元数据，只替换列表为去重后的全部记录。
        payload = structuredClone(payload);
        if (first.path.length === 0) {
          payload = rows;
        } else {
          let container: unknown = payload;
          for (const key of first.path.slice(0, -1)) {
            if (!container || typeof container !== 'object') throw new Error('PAGINATION_PAYLOAD_INVALID');
            container = Reflect.get(container, key);
          }
          if (!container || typeof container !== 'object') throw new Error('PAGINATION_PAYLOAD_INVALID');
          Reflect.set(container, first.path[first.path.length - 1]!, rows);
        }
      }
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

  private findJobList(value: unknown, path: string[] = []):
    { rows: unknown[]; path: string[]; total?: number } | undefined {
    if (Array.isArray(value)) return { rows: value, path };
    if (!value || typeof value !== 'object') return undefined;
    const reportedTotal = Reflect.get(value, 'total') ?? Reflect.get(value, 'Count');
    const total = typeof reportedTotal === 'number' && Number.isInteger(reportedTotal) && reportedTotal >= 0
      ? reportedTotal : undefined;
    const entries = Object.entries(value);
    const ordered = [
      ...entries.filter(([key]) => ['records', 'jobs', 'list', 'items', 'Data'].includes(key)),
      ...entries.filter(([key]) => !['records', 'jobs', 'list', 'items', 'Data'].includes(key)),
    ];
    for (const [key, nested] of ordered) {
      const found = this.findJobList(nested, [...path, key]);
      if (found) return { ...found, total: found.total ?? total };
    }
    return undefined;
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
