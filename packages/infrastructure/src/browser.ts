import { chromium, type Browser, type BrowserContext, type Page, type ElementHandle } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applicationUrlSchema, getJobPageInputSchema, getJobPageOutputSchema,
  exportJobsInputSchema, exportJobsOutputSchema, rawDiscoveredJobSchema,
  webSearchInputSchema, webSearchOutputSchema, webSearchResultItemSchema,
  type GetJobPageInput, type GetJobPageOutput, type ExportJobsInput, type ExportJobsOutput,
  type WebSearchInput, type WebSearchOutput,
} from '@paochi/contracts';

export async function webSearch(input: WebSearchInput): Promise<WebSearchOutput> {
  try {
    const options = webSearchInputSchema.parse(input);
    const apiKey = process.env.SERPER_API_KEY?.trim();
    if (!apiKey) throw new Error('请在 .env 中配置 SERPER_API_KEY。');
    const response = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: options.query, num: options.limit }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const hint = response.status === 401 || response.status === 403 ? '请检查 SERPER_API_KEY。'
        : response.status === 429 ? '请求被限流或配额已耗尽。' : '上游服务请求失败。';
      throw new Error(`Serper HTTP ${response.status}：${hint}`);
    }
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Serper 返回了无效的搜索响应。');
    }
    const { answerBox, organic } = data as Record<string, unknown>;
    if (organic !== undefined && !Array.isArray(organic)) {
      throw new Error('Serper 返回了无效的 organic 列表。');
    }
    const results: Extract<WebSearchOutput, { status: 'SUCCESS' }>['results'] = [];
    for (const item of [answerBox, ...(organic ?? [])]) {
      if (!item || typeof item !== 'object') continue;
      const { title, link, snippet } = item as Record<string, unknown>;
      const parsed = webSearchResultItemSchema.safeParse({ title, url: link, snippet });
      if (!parsed.success) continue;
      const url = new URL(parsed.data.url);
      url.hash = '';
      results.push({ ...parsed.data, url: url.href });
      if (results.length >= options.limit) break;
    }
    return webSearchOutputSchema.parse({
      status: 'SUCCESS', query: options.query, results, total: results.length,
    });
  } catch (error) {
    return webSearchOutputSchema.parse({
      status: error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'TIMED_OUT' : 'FAILED',
      error: error instanceof Error && error.message ? error.message : '网页搜索失败。',
    });
  }
}

type Session = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  elements: Map<string, ElementHandle<HTMLElement | SVGElement>>;
  timer?: ReturnType<typeof setTimeout>;
};
const sessions = new Map<string, Session>();

async function releaseSession(pageRef: string): Promise<void> {
  const session = sessions.get(pageRef);
  if (!session) return;
  sessions.delete(pageRef);
  clearTimeout(session.timer);
  await session.context.close().catch(() => {});
  await session.browser.close().catch(() => {});
}

async function detectTakeover(page: Page, forbidden = false): Promise<GetJobPageOutput | undefined> {
  const text = (await page.locator('body').innerText({ timeout: 500 }).catch(() => '')).slice(0, 10_000);
  let reason: 'QR_LOGIN_REQUIRED' | 'SLIDER_CAPTCHA' | 'SMS_VERIFICATION' | 'SECURITY_CHECK' | undefined;
  if (/扫码|二维码|qr[ _-]?code|scan.{0,30}(qr|code)/i.test(text)) reason = 'QR_LOGIN_REQUIRED';
  else if (/拖动.{0,20}(滑块|验证)|滑块验证|滑动验证|slider captcha|slide.{0,20}verif/i.test(text)) reason = 'SLIDER_CAPTCHA';
  else if (/短信验证|短信验证码|短信接码|sms verification/i.test(text)) reason = 'SMS_VERIFICATION';
  else if (forbidden || /安全验证|安全检查|访问受限|访问异常|security check|verify you are human|access denied|captcha/i.test(text)) {
    reason = 'SECURITY_CHECK';
  }
  if (!reason) return;
  const takeoverUrl = applicationUrlSchema.safeParse(page.url());
  return getJobPageOutputSchema.parse({
    status: 'NEED_TAKEOVER', reason, message: '页面需要人工完成登录或验证。',
    ...(takeoverUrl.success ? { takeoverUrl: takeoverUrl.data } : {}),
  });
}

async function captureSnapshot(session: Session, pageRef: string): Promise<GetJobPageOutput> {
  const { page } = session;
  // 等待防抖搜索和 SPA 渲染收敛，避免正文已更新但元素仍来自上一帧。
  await page.evaluate(() => new Promise<void>((done) => {
    const started = Date.now();
    let quiet: ReturnType<typeof setTimeout>;
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        clearTimeout(limit);
        observer.disconnect();
        done();
      }, Math.max(500, 800 - (Date.now() - started)));
    });
    const limit = setTimeout(() => {
      clearTimeout(quiet);
      observer.disconnect();
      done();
    }, 3000);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    quiet = setTimeout(() => {
      clearTimeout(limit);
      observer.disconnect();
      done();
    }, 800);
  }));
  // SPA 常以 div/span 绑定点击事件，结合可见样式识别最内层的交互节点。
  const marker = `paochi-${randomUUID()}`;
  await page.evaluate((attribute) => {
    for (const node of document.querySelectorAll<HTMLElement>('body *')) {
      if (['SCRIPT', 'STYLE', 'LINK', 'META'].includes(node.tagName)) continue;
      if (node instanceof HTMLLabelElement && node.control instanceof HTMLInputElement
          && ['checkbox', 'radio'].includes(node.control.type)) {
        node.setAttribute(attribute, '');
        continue;
      }
      if (getComputedStyle(node).cursor !== 'pointer' && !node.hasAttribute('onclick')) continue;
      if (!node.getClientRects().length || !node.textContent?.trim()) continue;
      const nested = Array.from(node.children).some((child) =>
        getComputedStyle(child).cursor === 'pointer' && child.textContent?.trim() === node.textContent?.trim());
      if (!nested) node.setAttribute(attribute, '');
    }
  }, marker);
  const handles = await page.$$(`a[href], button, input, select, textarea, [role], [contenteditable="true"], [tabindex], [${marker}]`);
  await page.evaluate((attribute) => {
    for (const node of document.querySelectorAll(`[${attribute}]`)) node.removeAttribute(attribute);
  }, marker);
  const elements: Extract<GetJobPageOutput, { status: 'SUCCESS' }>['elements'] = [];
  const references: Session['elements'] = new Map();
  let truncated = false;
  try {
    for (const handle of handles) {
      if (!await handle.isVisible()) continue;
      if (!await handle.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor);
          if (Number(style.opacity) === 0 || style.visibility === 'hidden' || style.visibility === 'collapse'
              || ancestor.hasAttribute('inert')) return false;
        }
        return true;
      })) continue;
      if (elements.length >= 100) { truncated = true; break; }
      const data = await handle.evaluate((node) => {
        const tag = node.tagName.toLowerCase();
        const input = node instanceof HTMLInputElement ? node
          : node instanceof HTMLLabelElement && node.control instanceof HTMLInputElement ? node.control : undefined;
        const role = node.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button'
          : tag === 'select' ? 'combobox' : input?.type === 'checkbox' ? 'checkbox'
          : input?.type === 'radio' ? 'radio' : input && ['submit', 'button', 'reset'].includes(input.type) ? 'button'
          : tag === 'input' || tag === 'textarea' || (node instanceof HTMLElement && node.isContentEditable) ? 'textbox' : 'button');
        const labelledBy = (node.getAttribute('aria-labelledby') ?? '').split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
        const field = input ?? (node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement ? node : undefined);
        const labels = field ? Array.from(field.labels ?? []).map((label) => label.textContent ?? '').join(' ') : '';
        const label = (node.getAttribute('aria-label') || labelledBy || labels || node.textContent?.trim()
          || node.getAttribute('placeholder') || node.getAttribute('title') || input?.value || '').trim();
        const enabled = !node.matches(':disabled') && !field?.matches(':disabled')
          && node.getAttribute('aria-disabled') !== 'true' && field?.getAttribute('aria-disabled') !== 'true' && !node.closest('[inert]');
        const group: 'navigation' | 'filter' | 'job_item' | 'content' = node.closest('header, nav, [role="banner"], [role="navigation"]') ? 'navigation'
          : field || ['checkbox', 'radio', 'combobox', 'textbox'].includes(role) ? 'filter'
          : node.closest('article, li, [role="listitem"]') ? 'job_item' : 'content';
        return {
          role, label, group, enabled,
          ...(field ? { value: field.value } : {}),
          ...(input && ['checkbox', 'radio'].includes(input.type) ? { checked: input.checked }
            : node.hasAttribute('aria-checked') ? { checked: node.getAttribute('aria-checked') === 'true' } : {}),
          ...(node instanceof HTMLAnchorElement ? { href: node.href } : {}),
        };
      });
      if (!['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'tab', 'menuitem', 'option', 'switch', 'slider', 'spinbutton'].includes(data.role)) continue;
      if (data.label.length > 300) truncated = true;
      const href = data.href ? applicationUrlSchema.safeParse(data.href) : undefined;
      const elementRef = randomUUID();
      const { href: ignoredHref, ...fields } = data;
      elements.push({ elementRef, ...fields, label: fields.label.slice(0, 300), ...(href?.success ? { href: href.data } : {}) });
      references.set(elementRef, handle);
    }
    const title = await page.title();
    const fullText = [title, await page.locator('body').innerText()].filter(Boolean).join('\n');
    const url = new URL(page.url());
    const actualUrl = url.href;
    // 仅本地受控 HTTP 靶场沿用既有例外，公网仍按 HTTPS 契约校验。
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.protocol = 'https:';
    const result = getJobPageOutputSchema.parse({
      status: 'SUCCESS', pageRef, url: url.href, title, elements,
      text: fullText.slice(0, 10_000), truncated: truncated || fullText.length > 10_000,
    });
    for (const handle of session.elements.values()) await handle.dispose().catch(() => {});
    session.elements = references;
    return result.status === 'SUCCESS' ? { ...result, url: actualUrl } : result;
  } finally {
    const retained = new Set(session.elements.values());
    for (const handle of handles) if (!retained.has(handle)) await handle.dispose().catch(() => {});
  }
}

export async function getJobPage(input: GetJobPageInput): Promise<GetJobPageOutput> {
  let pageRef: string | undefined;
  let session: Session | undefined;
  let browser: Browser | undefined;
  try {
    let targetUrl: string | undefined;
    let candidate = input;
    if (input.action === 'OPEN') {
      const url = new URL(input.url);
      targetUrl = url.href;
      if (url.protocol === 'http:' && !url.username && !url.password &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.protocol = 'https:';
      candidate = { ...input, url: url.href };
    }
    const options = getJobPageInputSchema.parse(candidate);
    let forbidden = false;
    if (options.action === 'OPEN') {
      const deadline = Date.now() + options.timeoutMs;
      browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: options.timeoutMs });
      const context = await browser.newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(options.timeoutMs);
      session = { browser, context, page, elements: new Map() };
      pageRef = randomUUID();
      sessions.set(pageRef, session);
      const response = await page.goto(targetUrl!, {
        waitUntil: 'domcontentloaded', timeout: Math.max(1, deadline - Date.now()),
      });
      forbidden = response?.status() === 403;
      if (!forbidden) {
        await page.waitForFunction(() => Boolean(document.body?.innerText.trim()), undefined,
          { timeout: Math.max(1, deadline - Date.now()) });
        await page.waitForLoadState('networkidle', { timeout: Math.min(3000, Math.max(1, deadline - Date.now())) })
          .catch(() => {});
      }
    } else {
      pageRef = options.pageRef;
      session = sessions.get(pageRef);
      if (!session || session.page.isClosed()) throw new Error('PAGE_REF_NOT_FOUND');
      clearTimeout(session.timer);
      const takeover = await detectTakeover(session.page);
      if (takeover) return takeover;
      if (options.action !== 'OBSERVE') {
        const element = session.elements.get(options.elementRef);
        if (!element || !await element.evaluate((node) => node.isConnected)) throw new Error('ELEMENT_REF_NOT_FOUND');
        if (options.action === 'CLICK') {
          const popup = session.page.waitForEvent('popup', { timeout: 3000 }).catch(() => undefined);
          const [, opened] = await Promise.all([element.click(), popup]);
          if (opened) session.page = opened;
        }
        else if (options.action === 'FILL') {
          const field = await element.evaluate((node) => ({
            keyboard: node instanceof HTMLTextAreaElement || (node instanceof HTMLElement && node.isContentEditable)
              || (node instanceof HTMLInputElement && ['text', 'search', 'email', 'tel', 'url', 'password'].includes(node.type)),
            search: node instanceof HTMLInputElement && (node.type === 'search'
              || /搜索|search|query/i.test([node.getAttribute('placeholder'), node.getAttribute('name'),
                node.getAttribute('aria-label'), node.className, node.getAttribute('role')].join(' '))),
          }));
          await element.fill(field.keyboard ? '' : options.value);
          if (field.keyboard) await element.type(options.value);
          if (field.search) await element.press('Enter');
        }
        else await element.setChecked(options.checked);
        await session.page.waitForLoadState('domcontentloaded');
        if (options.action === 'CLICK' || options.action === 'FILL') {
          await session.page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
          await session.page.waitForFunction(() => Boolean(document.body?.innerText.trim()), undefined,
            { timeout: 3000 });
        }
      }
    }
    const takeover = await detectTakeover(session.page, forbidden);
    if (takeover) return takeover;
    return await captureSnapshot(session, pageRef);
  } catch (error) {
    if (session && !session.page.isClosed()) {
      const takeover = await detectTakeover(session.page).catch(() => undefined);
      if (takeover) return takeover;
    }
    if (input.action === 'OPEN' && pageRef) await releaseSession(pageRef);
    else if (browser && !session) await browser.close().catch(() => {});
    return getJobPageOutputSchema.parse({
      status: error instanceof Error && error.name === 'TimeoutError' ? 'TIMED_OUT' : 'FAILED',
      error: error instanceof Error ? error.message : '浏览器页面操作失败。',
    });
  } finally {
    if (pageRef && session && sessions.has(pageRef)) {
      if (session.page.isClosed()) await releaseSession(pageRef);
      else {
        clearTimeout(session.timer);
        const reference = pageRef;
        session.timer = setTimeout(() => { void releaseSession(reference); }, 60_000);
        session.timer.unref();
      }
    }
  }
}

export async function exportJobs(input: ExportJobsInput): Promise<ExportJobsOutput> {
  try {
    const options = exportJobsInputSchema.parse(input);
    const fileName = options.fileName ?? `jobs.${options.format}`;
    if (basename(fileName) !== fileName || /[<>:"/\\|?*\x00-\x1f]/.test(fileName) ||
        /[. ]$/.test(fileName) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(fileName)) {
      throw new Error('INVALID_FILE_NAME');
    }
    for (const path of [options.exportDir, options.outputPath]) {
      if (path && (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path) || /[\x00-\x1f]/.test(path))) {
        throw new Error('INVALID_EXPORT_PATH');
      }
    }
    const filePath = options.outputPath ? resolve(options.outputPath)
      : resolve(options.exportDir ?? resolve(tmpdir(), 'paochi-exports'), fileName);
    const targetName = basename(filePath);
    if (/[<>:"/\\|?*\x00-\x1f]/.test(targetName) || /[. ]$/.test(targetName) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(targetName)) throw new Error('INVALID_FILE_NAME');
    let content: string;
    if (options.format === 'json') content = JSON.stringify(options.jobs, null, 2);
    else {
      const columns = Object.keys(rawDiscoveredJobSchema.shape);
      const cell = (value: string | undefined) => `"${(value ?? '').replace(/\\/g, '\\\\')
        .replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, '\\n').replace(/"/g, '""')}"`;
      const rows = options.jobs.map((job) => {
        const values = new Map(Object.entries(job));
        return columns.map((column) => cell(values.get(column))).join(',');
      });
      content = `\uFEFF${[columns.map(cell).join(','), ...rows].join('\r\n')}\r\n`;
    }
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, 'utf8');
    return exportJobsOutputSchema.parse({
      status: 'SUCCESS', filePath, fileName: targetName, format: options.format, count: options.jobs.length, content,
    });
  } catch (error) {
    return exportJobsOutputSchema.parse({
      status: 'FAILED', error: error instanceof Error ? error.message : '岗位数据导出失败。',
    });
  }
}
