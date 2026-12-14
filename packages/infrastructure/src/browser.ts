import { formatJobDetail } from './jd-pipeline.js';
import { chromium, type Browser, type BrowserContext, type Page, type ElementHandle } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applicationUrlSchema, getJobPageInputSchema, getJobPageOutputSchema,
  exportJobsInputSchema, exportJobsOutputSchema, rawDiscoveredJobSchema, jobBatchSchema, jobExportSchema,
  webSearchInputSchema, webSearchOutputSchema, webSearchResultItemSchema,
  type GetJobPageInput, type GetJobPageOutput, type ExportJobsInput, type ExportJobsOutput,
  type WebSearchInput, type WebSearchOutput, type WebSearchOptions, type CompanyDirectory, type JobBatchStorePort, type JobExtraction, type RawDiscoveredJob, type RuntimeWriteOwner, type JobBatch,
} from '@paochi/contracts';

export async function webSearch(input: WebSearchInput, optionsParam?: WebSearchOptions): Promise<WebSearchOutput> {
  try {
    const options = webSearchInputSchema.parse(input);
    const store = optionsParam?.companyStore;

    const directory = store as (typeof store & { markCompanySearched?: (id: string) => Promise<void> });
    // 1. 尝试提取搜索词中的目标企业，执行本地前置拦截 (Fast-Path)
    if (store) {
      const cleanedTarget = options.query
        .replace(/(?:校园?|社会?)?招聘|校招|社招|实习(?:生)?|官网|门户|工作|职位|\d{4}届?|最新|官方|jobs?|careers?|recruitment/gi, ' ')
        .trim();

      let matchedCompany: CompanyDirectory | undefined;
      if (cleanedTarget) {
        matchedCompany = await store.lookupCompany(cleanedTarget);
      }
      if (!matchedCompany) {
        matchedCompany = await store.lookupCompany(options.query);
      }

      if (!matchedCompany) {
        const allCompanies = await store.listCompanies(500);
        const qLower = options.query.toLowerCase();
        const candidateList: Array<{ comp: CompanyDirectory; matchLen: number }> = [];
        for (const comp of allCompanies) {
          if (qLower.includes(comp.name.toLowerCase())) {
            candidateList.push({ comp, matchLen: comp.name.length });
            continue;
          }
          for (const alias of comp.aliases) {
            if (alias && qLower.includes(alias.toLowerCase())) {
              candidateList.push({ comp, matchLen: alias.length });
              break;
            }
          }
        }
        if (candidateList.length > 0) {
          candidateList.sort((a, b) => b.matchLen - a.matchLen);
          matchedCompany = candidateList[0].comp;
        }
      }

      if (matchedCompany) {
        const results: Extract<WebSearchOutput, { status: 'SUCCESS' }>['results'] = [];
        const seenUrls = new Set<string>();

        // 1. 专职日常实习通道 (在校生日常实习、暑期实习直聘专线)
        if (matchedCompany.internshipUrl && !seenUrls.has(matchedCompany.internshipUrl)) {
          seenUrls.add(matchedCompany.internshipUrl);
          results.push({
            title: `${matchedCompany.name} - 官方日常实习/实习生招聘专线`,
            url: matchedCompany.internshipUrl,
            snippet: `【官方日常实习专线】状态: ${matchedCompany.status}；主名称: ${matchedCompany.name}；适合在校生日常实习、暑期实习与算法/工程实习生直投。`,
            domainMatch: true,
            isJobHub: true,
          });
        }

        // 2. 飞书 / Moka / 北森等 ATS 直聘系统通道
        if (matchedCompany.atsUrl && !seenUrls.has(matchedCompany.atsUrl)) {
          seenUrls.add(matchedCompany.atsUrl);
          results.push({
            title: `${matchedCompany.name} - 官方直聘系统 (ATS直达通道)`,
            url: matchedCompany.atsUrl,
            snippet: `【ATS直聘系统】挂载在官方招聘系统（如飞书/Moka），页面纯净无多余动效，岗位列表结构清晰，便于自动化快速抽取。`,
            domainMatch: true,
            isJobHub: true,
          });
        }

        // 3. 官方校园招聘门户 (应届秋招/春招大厅)
        if (matchedCompany.campusUrl && !seenUrls.has(matchedCompany.campusUrl)) {
          seenUrls.add(matchedCompany.campusUrl);
          results.push({
            title: `${matchedCompany.name} - 官方校园招聘门户 (应届校招大厅)`,
            url: matchedCompany.campusUrl,
            snippet: `【官方校招大厅】状态: ${matchedCompany.status}；主名称: ${matchedCompany.name}；面向应届毕业生秋招与春招正式项目，包含全景项目介绍与职位通道。`,
            domainMatch: true,
            isJobHub: true,
          });
        }

        // 4. 官方社会招聘主页
        if (matchedCompany.socialUrl && !seenUrls.has(matchedCompany.socialUrl)) {
          seenUrls.add(matchedCompany.socialUrl);
          results.push({
            title: `${matchedCompany.name} - 官方社会招聘主页`,
            url: matchedCompany.socialUrl,
            snippet: `【官方社会招聘】面向具备全职工作经验的社会专业人才。`,
            domainMatch: true,
            isJobHub: false,
          });
        }

        if (results.length > 0) {
          return webSearchOutputSchema.parse({
            status: 'SUCCESS',
            query: options.query,
            total: results.length,
            results,
          });
        }
        if (matchedCompany.lastSearchedAt && Date.now() - Date.parse(matchedCompany.lastSearchedAt) < 86400000) {
          return { status: 'SUCCESS', query: options.query, results: [], total: 0 };
        }
        await directory?.markCompanySearched?.(matchedCompany.id);
      }
    }

    // 2. 本地未命中，穿透保底执行真实在线搜索 (Fallback)
    const engine = (process.env.SEARCH_ENGINE?.trim() || 'serper').toLowerCase();
    const apiKey = process.env.SEARCH_API_KEY?.trim();
    if (!apiKey) throw new Error('请在 .env 中配置 SEARCH_API_KEY。');

    let data: unknown;
    if (engine === 'deepseek') {
      const response = await fetch('https://api.deepseek.com/v1/tools/search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: options.query, count: options.limit }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403 ? '请检查 SEARCH_API_KEY。'
          : response.status === 429 ? '请求被限流或配额已耗尽。' : '上游服务请求失败。';
        throw new Error(`DeepSeek Search HTTP ${response.status}：${hint}`);
      }
      const raw: unknown = await response.json();
      const items = Array.isArray((raw as any)?.results)
        ? (raw as any).results
        : Array.isArray((raw as any)?.data)
          ? (raw as any).data
          : [];
      data = {
        organic: items.map((item: any) => ({
          title: item?.title ?? '',
          link: item?.url ?? item?.link ?? '',
          snippet: item?.snippet ?? item?.content ?? '',
        })),
      };
    } else {
      const response = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: options.query, num: options.limit }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403 ? '请检查 SEARCH_API_KEY。'
          : response.status === 429 ? '请求被限流或配额已耗尽。' : '上游服务请求失败。';
        throw new Error(`Serper HTTP ${response.status}：${hint}`);
      }
      data = await response.json();
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('搜索引擎返回了无效的搜索响应。');
    }
    const { answerBox, organic } = data as Record<string, unknown>;
    if (organic !== undefined && !Array.isArray(organic)) {
      throw new Error('Serper 返回了无效的 organic 列表。');
    }
    const isThirdPartyOrAggregator = (title: string, urlStr: string): boolean => {
      const combined = `${title} ${urlStr}`.toLowerCase();
      return /大学|就业网|就业指导|高校|牛客|nowcoder|知乎|小红书|boss|直聘|zhipin|liepin|51job|zhaopin\.com|lagou|shixiseng|kanzhun|maimai|google\.[a-z.]+\/goto|baidu\.com\/link|bing\.com\/ck/i.test(combined);
    };
    const matchesDomain = (urlStr: string, siteDomains?: string[]): boolean => {
      if (!siteDomains || siteDomains.length === 0) return true;
      try {
        const host = new URL(urlStr).hostname.toLowerCase();
        return siteDomains.some(d => host === d.toLowerCase() || host.endsWith('.' + d.toLowerCase()));
      } catch {
        return false;
      }
    };
    const isJobHubUrl = (urlStr: string, portalType: string): boolean => {
      if (portalType === 'internship') {
        return /post\.html|\/jobs|\/list|\/position|\/search|\/campusrecruit|\/trainee|\/internship/i.test(urlStr);
      }
      if (portalType === 'job_hub') {
        return /post\.html|\/jobs|\/list|\/position|\/search|\/campusrecruit|\/trainee/i.test(urlStr);
      }
      return false;
    };
    const isLandingUrl = (urlStr: string, title: string): boolean => {
      const combined = `${urlStr} ${title}`.toLowerCase();
      return /land\.html|landing|topic|activity|special|news|dynamic|\/article\//i.test(combined);
    };

    const candidates: Array<{ item: Extract<WebSearchOutput, { status: 'SUCCESS' }>['results'][number]; score: number }> = [];
    for (const item of [answerBox, ...(organic ?? [])]) {
      if (!item || typeof item !== 'object') continue;
      const { title, link, snippet } = item as Record<string, unknown>;
      const parsed = webSearchResultItemSchema.safeParse({ title, url: link, snippet });
      if (!parsed.success) continue;
      const url = new URL(parsed.data.url);
      url.hash = '';
      const cleanUrl = url.href;

      if (options.excludeAggregators && isThirdPartyOrAggregator(String(title || ''), cleanUrl)) {
        continue;
      }
      if (options.siteDomains && options.siteDomains.length > 0 && !matchesDomain(cleanUrl, options.siteDomains)) {
        continue;
      }

      const domainMatch = options.siteDomains && options.siteDomains.length > 0 ? true : undefined;
      const isHub = isJobHubUrl(cleanUrl, options.portalType);
      const isLand = isLandingUrl(cleanUrl, String(title || ''));

      let score = 0;
      if (isHub) score += 20;
      if (isLand) score -= 30;
      if (options.portalType === 'internship' && /实习|intern/i.test(String(title || '') + cleanUrl)) score += 10;

      candidates.push({
        item: {
          ...parsed.data,
          url: cleanUrl,
          ...(domainMatch ? { domainMatch } : {}),
          ...(isHub ? { isJobHub: true } : {}),
        },
        score,
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    const results = candidates.slice(0, options.limit).map(c => c.item);

    // 3. 后置回写沉淀：将搜索发现的权威招聘入口自动注册到本地企业库
    if (store && results.length > 0) {
      const top = results[0];
      if (top && !isThirdPartyOrAggregator(top.title, top.url)) {
        const cleanedName = options.query
          .replace(/(?:校园?|社会?)?招聘|校招|社招|实习(?:生)?|官网|门户|工作|职位|\d{4}届?|最新|官方|jobs?|careers?|recruitment/gi, ' ')
          .trim();
        const detectedName = cleanedName || top.title.split(/[-_|—]/)[0].trim();
        if (detectedName && detectedName.length <= 50) {
          try {
            const isCampus = /campus|校招|实习|trainee|intern/i.test(options.query + top.url + top.title);
            const registered = await store.registerCompany({
              name: detectedName,
              aliases: [detectedName],
              campusUrl: isCampus ? top.url : undefined,
              socialUrl: !isCampus ? top.url : undefined,
              status: 'CANDIDATE',
            });
            await directory?.markCompanySearched?.(registered.id);
          } catch {
            // 忽略注册异常，保证搜索流程不受阻碍
          }
        }
      }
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
  snapshotRef?: string;
  snapshotUrl?: string;
  taskId?: string;
  timer?: ReturnType<typeof setTimeout>;
};
const sessions = new Map<string, Session>();
type BatchContext = { taskId: string; store: JobBatchStorePort; owner?: RuntimeWriteOwner; signal?: AbortSignal };

const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
const normalizeCompany = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export function getJobIdentity(job: RawDiscoveredJob, sourceUrl: string): string {
  const company = normalizeCompany(job.company);
  if (job.platformJobId) return JSON.stringify([company, new URL(job.url ?? sourceUrl).origin, job.platformJobId]);
  if (job.url) return JSON.stringify([company, 'url', new URL(job.url).href]);
  return JSON.stringify([company, 'title', fingerprint(job.title.normalize('NFKC').trim().replace(/\s+/g, ' '))]);
}

function extractionId(taskId: string, pageRef: string, snapshotRef: string, mapping: JobExtraction,
  nextPageSelector?: string, maxPages = 20): string {
  const hex = fingerprint(JSON.stringify([taskId, pageRef, snapshotRef, mapping, nextPageSelector?.trim() ?? '', maxPages]));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function batchResult(batch: JobBatch, pageRef: string, snapshotRef: string): GetJobPageOutput {
  return getJobPageOutputSchema.parse({ status: 'SUCCESS', pageRef, snapshotRef, url: batch.sourceUrl,
    title: batch.company, text: '', elements: [], truncated: false,
    batch: { batchRef: batch.id, count: batch.jobs.length, matchedCount: batch.matchedCount,
      rejectedCount: batch.rejectedCount, preview: batch.jobs.slice(0, 3), errors: batch.errors.slice(0, 5) } });
}

async function extractBatch(session: Session, pageRef: string, snapshotRef: string,
  mapping: JobExtraction, context?: BatchContext, nextPageSelector?: string, maxPages = 20): Promise<GetJobPageOutput> {
  if (!context) throw new Error('BATCH_CONTEXT_REQUIRED');
  if (session.taskId && session.taskId !== context.taskId) throw new Error('PAGE_TASK_MISMATCH');
  if (!session.snapshotRef || session.snapshotRef !== snapshotRef) throw new Error('STALE_SNAPSHOT_REF');
  const normalizeUrl = (u?: string) => u ? u.replace(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/, 'https://$1') : '';
  if (normalizeUrl(session.page.url()) !== normalizeUrl(session.snapshotUrl)) throw new Error('STALE_SNAPSHOT_NAVIGATION');

  const readPageRows = async () => {
    return await session.page.evaluate((mapping) => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>(mapping.rowSelector)).filter(row =>
        row.getClientRects().length > 0 && getComputedStyle(row).visibility === 'visible' && !row.closest('[hidden],[inert]'));
      for (const field of Object.values(mapping.fields)) {
        if (field?.selector) document.querySelector(field.selector); // Validate even on empty pages.
      }
      const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
      const company = normalize(mapping.company);
      const brand = mapping.company.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
      const brandPattern = new RegExp(`(?:^|[^a-z0-9])${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9])`, 'u');
      const containsBrand = (value: string) => normalize(value) === company || (brand.length > 1
        && brandPattern.test(value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')));
      const evidenced = Array.from(document.querySelectorAll<HTMLElement>('body *')).some(node => {
        if (!node.getClientRects().length || ['SCRIPT', 'STYLE'].includes(node.tagName)
            || getComputedStyle(node).visibility !== 'visible') return false;
        if (node.matches('h1, h2, h3, h4, h5, h6, [role="heading"]') && containsBrand(node.innerText)) return true;
        if (node instanceof HTMLImageElement && containsBrand(node.alt)) return true;
        const text = node.innerText?.trim();
        return text && text.split(/\n/).some(line => normalize(line) === company);
      }) || containsBrand(document.title);
      return { evidenced, url: location.href, title: document.title, rows: rows.map(row => {
        const values: Record<string, string> = {};
        let error: string | undefined;
        for (const [name, field] of Object.entries(mapping.fields)) {
          if (!field) continue;
          const node = field.selector ? row.querySelector<HTMLElement>(field.selector) : row;
          if (!node) continue;
          if (name === 'url') {
            if (node instanceof HTMLAnchorElement && (!field.attribute || field.attribute === 'href')) {
              if (node.getAttribute('href')?.trim()) values.url = node.href;
            }
          } else {
            const value = (field.attribute ? node.getAttribute(field.attribute) : node.innerText)?.trim();
            if (value) values[name] = value;
          }
        }
        if (!values.url) {
          const outer = row.closest<HTMLAnchorElement>('a[href]');
          const nested = row.querySelectorAll<HTMLAnchorElement>('a[href]');
          const link = outer ?? (nested.length === 1 ? nested[0] : undefined);
          if (link?.getAttribute('href')?.trim() && link.protocol === 'https:' && link.href !== location.href) values.url = link.href;
        }
        if (!values.rawSnippet && row.innerText?.trim()) values.rawSnippet = row.innerText.trim();
        if (/已停止接受|不再接受.{0,12}申请|职位已关闭|岗位已关闭|no longer accepting|position (?:has been |is )?closed/i.test(row.innerText)) {
          error = 'JOB_CLOSED';
        }
        return { values, error };
      }) };
    }, mapping);
  };

  const initialExtracted = await readPageRows();
  if (normalizeUrl(initialExtracted.url) !== normalizeUrl(session.snapshotUrl) || normalizeUrl(session.page.url()) !== normalizeUrl(session.snapshotUrl)) {
    throw new Error('STALE_SNAPSHOT_NAVIGATION');
  }
  if (!initialExtracted.evidenced) throw new Error('COMPANY_NOT_EVIDENCED');

  const sourceUrl = session.snapshotUrl || initialExtracted.url;
  const allRows: typeof initialExtracted.rows = [...initialExtracted.rows];
  const seenRowSignatures = new Set(allRows.map(r => r.values.platformJobId || r.values.url || r.values.title));

  // 如果指定了 nextPageSelector 或页面存在通用翻页器，自动在底层连续翻页抓取
  let effectiveNextSelector = nextPageSelector?.trim();
  if (effectiveNextSelector && !(await session.page.locator(effectiveNextSelector).first().isVisible().catch(() => false))) {
    effectiveNextSelector = undefined;
  }
  if (!effectiveNextSelector) {
    try {
      effectiveNextSelector = await session.page.evaluate(() => {
        const candidates = [
          'li.atsx-pagination-next:not(.atsx-pagination-disabled)',
          '.btn-next:not([disabled]):not(.is-disabled)',
          '.ant-pagination-next:not([aria-disabled="true"]):not(.ant-pagination-disabled)',
          '.next-pagination-item.next-next:not([disabled]):not([aria-disabled="true"])',
          '[class*="next-next"]:not([disabled]):not(.disabled)',
          'li[title*="下一页"]:not(.ant-pagination-disabled)',
          'button[aria-label*="下一页"]:not([disabled])',
          'a[aria-label*="下一页"]:not([disabled])',
          '[class*="pagination-next"]:not([disabled]):not(.disabled)',
          '[class*="btn-next"]:not([disabled]):not(.disabled)',
          '[class*="page-next"]:not([disabled]):not(.disabled)',
          '.next-page:not(.disabled)',
        ];
        for (const sel of candidates) {
          const el = document.querySelector<HTMLElement>(sel);
          if (el && el.getBoundingClientRect().width > 0 && !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true' && !/\b(?:disabled|is-disabled)\b/i.test(el.className)) {
            return sel;
          }
        }
        return undefined;
      });
    } catch {}
  }

  let currentPage = 1;
  if (effectiveNextSelector) {
    // 给本轮留出回执时间。长列表下一次可以从当前页继续读取。
    const until = Date.now() + 45_000;
    while (currentPage < maxPages && Date.now() < until) {
      const canProceed = await session.page.evaluate((selector) => {
        const btn = document.querySelector<HTMLElement>(selector);
        if (!btn) return false;
        const rect = btn.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        if (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') return false;
        if (/\b(?:disabled|is-disabled)\b/i.test(btn.className)) return false;
        return true;
      }, effectiveNextSelector);

      if (!canProceed) break;

      try {
        const prevCount = allRows.length;
        // 招聘助手的新手引导会挡住翻页按钮，仅关闭明确可跳过的引导。
        if (await session.page.locator('.hire-ai-assistant-guide-cn-mask').first().isVisible()) {
          await session.page.getByText('稍后再说', { exact: true }).first().click({ timeout: 2000 });
        }
        const nextElement = session.page.locator(effectiveNextSelector).first();
        await nextElement.scrollIntoViewIfNeeded({ timeout: 2500 });
        await nextElement.click({ timeout: 2500 });

        await session.page.waitForTimeout(300);
        await session.page.waitForFunction(() => {
          const spinning = document.querySelector(
            '.ant-spin-spinning, .rocket-spin-spinning, [class*="spin-spinning"], [class*="globalLoading"], [class*="loading__"], [class*="loading-container"], [class*="loading-wrapper"], [class*="loading-content"], [class*="loading-block"], [class*="loading-item"], [class*="skeleton"], [role="progressbar"]'
          );
          return !spinning;
        }, undefined, { timeout: 3500 }).catch(() => {});

        let nextPageData = await readPageRows();
        const startWait = Date.now();
        while (Date.now() - startWait < 12000) {
          const hasNew = nextPageData.rows.some(r => !seenRowSignatures.has(r.values.platformJobId || r.values.url || r.values.title));
          if (hasNew) break;
          await session.page.waitForTimeout(350);
          nextPageData = await readPageRows();
        }

        let addedThisPage = 0;
        for (const row of nextPageData.rows) {
          const sig = row.values.platformJobId || row.values.url || row.values.title;
          if (!seenRowSignatures.has(sig)) {
            seenRowSignatures.add(sig);
            allRows.push(row);
            addedThisPage++;
          }
        }

        currentPage++;
        if (addedThisPage === 0 || allRows.length === prevCount) break;
      } catch {
        break;
      }
    }
  }

  const jobs: RawDiscoveredJob[] = [];
  const errors: { row: number; reason: string }[] = [];
  for (const [row, entry] of allRows.entries()) {
    const parsed = rawDiscoveredJobSchema.safeParse({ ...entry.values, company: mapping.company });
    if (entry.error || !parsed.success) {
      errors.push({ row, reason: entry.error ?? (parsed.success ? '' : parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')) });
    } else jobs.push(parsed.data);
  }
  const now = new Date().toISOString();
  const batch = jobBatchSchema.parse({ id: extractionId(context.taskId, pageRef, snapshotRef, mapping, nextPageSelector, maxPages), version: 1, createdAt: now, updatedAt: now,
    taskId: context.taskId, sourceUrl, company: mapping.company, jobs,
    matchedCount: allRows.length, rejectedCount: errors.length, errors });
  await context.store.saveJobBatch(batch, context.owner);
  session.taskId = context.taskId;
  session.snapshotUrl = session.page.url();
  clearTimeout(session.timer);
  const receipt = batchResult(batch, pageRef, snapshotRef);
  if (currentPage > 1 && effectiveNextSelector && receipt.status === 'SUCCESS') {
    const next = session.page.locator(effectiveNextSelector).first();
    if (await next.isVisible().catch(() => false) && await next.evaluate(el =>
      !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true' &&
      !/\b(?:disabled|is-disabled)\b/i.test(el.className)).catch(() => false)) {
      // 分段采集必须给下一段新快照；原请求重放仍取同一份回执。
      const latest = await captureSnapshot(session, pageRef).catch(() => undefined);
      if (latest?.status === 'SUCCESS') {
        return { ...latest, batch: receipt.batch, truncated: true,
          text: '仍有下一页。请用本次新 snapshotRef 继续 EXTRACT，导出时按岗位去重。\n' + latest.text };
      }
    }
  }
  return receipt;
}

async function releaseSession(pageRef: string): Promise<void> {
  const session = sessions.get(pageRef);
  if (!session) return;
  sessions.delete(pageRef);
  clearTimeout(session.timer);
  await session.context.close().catch(() => {});
  await session.browser.close().catch(() => {});
}

export async function releaseTaskPages(taskId: string, pageRefs?: readonly string[]): Promise<void> {
  const selected = pageRefs === undefined ? undefined : new Set(pageRefs);
  await Promise.all([...sessions].filter(([pageRef, session]) => session.taskId === taskId && (!selected || selected.has(pageRef)))
    .map(([pageRef]) => releaseSession(pageRef)));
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
  // Read text, metadata and the exact nodes in one synchronous browser turn.
  const snapshot = await session.page.evaluateHandle(() => {
    const visible = (node: Element) => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (Number(style.opacity) === 0 || style.visibility === 'hidden' || style.visibility === 'collapse'
            || ancestor.hasAttribute('inert')) return false;
      }
      return true;
    };
    const nodes: HTMLElement[] = [];
    let truncated = false;
    const metadata = (node: HTMLElement) => {
        const path: string[] = [];
        for (let current: Element | null = node; current; current = current.parentElement) {
          const siblings: Element[] = current.parentElement ? Array.from(current.parentElement.children) : [current];
          path.unshift(`${current.tagName.toLowerCase()}:nth-child(${siblings.indexOf(current) + 1})`);
        }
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
        let label = (node.getAttribute('aria-label') || labelledBy || labels || node.textContent?.trim()
          || node.getAttribute('placeholder') || node.getAttribute('title') || input?.value || '').trim();
        // 分页组件方向按钮位置语义识别（纯图标、无文字按钮按容器内首末顺序判定）
        const pagContainer = node.closest('[class*="pagination"], [role="navigation"]');
        let isPosNext = false;
        let isPosPrev = false;
        if (pagContainer && (node.tagName === 'BUTTON' || node.getAttribute('role') === 'button' || node.matches('a, [class*="btn"], [class*="move"], [class*="arrow"]'))) {
          const moveCandidates = Array.from(pagContainer.querySelectorAll<HTMLElement>(
            '[class*="pagination-page-number-move"], [class*="pagination-move"], [class*="page-move"], [class*="arrow"], button, [role="button"]'
          )).filter(btn => {
            const txt = (btn.textContent ?? '').trim();
            return !/^\d+$/.test(txt) && !/^[.·…]+$/.test(txt) && visible(btn);
          });
          if (moveCandidates.length >= 2) {
            isPosPrev = node === moveCandidates[0] || Boolean(node.closest && node.closest('*') === moveCandidates[0]);
            isPosNext = node === moveCandidates[moveCandidates.length - 1] || Boolean(node.closest && node.closest('*') === moveCandidates[moveCandidates.length - 1]);
          }
        }

        const isBrickMove = node.matches('[class*="pagination-page-number-move"]')
          || Boolean(node.closest('[class*="pagination-page-number-move"]'));
        const moveButtons = isBrickMove ? Array.from(document.querySelectorAll('[class*="pagination-page-number-move"]')) : [];
        const isBrickNext = isBrickMove && moveButtons.length >= 2 && (node === moveButtons[moveButtons.length - 1] || Boolean(node.closest && node.closest('[class*="pagination-page-number-move"]') === moveButtons[moveButtons.length - 1]));
        const isBrickPrev = isBrickMove && moveButtons.length >= 2 && (node === moveButtons[0] || Boolean(node.closest && node.closest('[class*="pagination-page-number-move"]') === moveButtons[0]));

        const paginationNext = node.matches('[class*="pagination-next"], [class*="btn-next"], .btn-next, li[title*="下一页"]')
          || Boolean(node.closest('[class*="pagination-next"], [class*="btn-next"], .btn-next, li[title*="下一页"]'))
          || isBrickNext || isPosNext;
        const paginationPrev = node.matches('[class*="pagination-prev"], [class*="btn-prev"], .btn-prev, li[title*="上一页"]')
          || Boolean(node.closest('[class*="pagination-prev"], [class*="btn-prev"], .btn-prev, li[title*="上一页"]'))
          || isBrickPrev || isPosPrev;
        if (paginationNext && (!label || /right|next|下一页|图标/i.test(label) || label === '')) {
          label = '下一页';
        } else if (paginationPrev && (!label || /left|prev|上一页|图标/i.test(label) || label === '')) {
          label = '上一页';
        }
        const isElementDisabled = node.matches(':disabled, [disabled], .ant-pagination-disabled, [class*="button-disabled"], [class*="pagination-disabled"], [aria-disabled="true"]')
          || Boolean(field?.matches(':disabled, [disabled]'))
          || Boolean(node.closest('.ant-pagination-disabled, [class*="button-disabled"], [class*="pagination-disabled"], [aria-disabled="true"], [inert], [disabled]'))
          || field?.getAttribute('aria-disabled') === 'true';
        const enabled = !isElementDisabled;
        const group: 'navigation' | 'filter' | 'job_item' | 'content' = node.closest('header, nav, [role="banner"], [role="navigation"]') ? 'navigation'
          : field || ['checkbox', 'radio', 'combobox', 'textbox'].includes(role) ? 'filter'
          : node.closest('article, li, [role="listitem"]') ? 'job_item' : 'content';
        return {
          role, label, group, enabled, selector: path.join(' > '),
          ...(field ? { value: field.value } : {}),
          ...(input && ['checkbox', 'radio'].includes(input.type) ? { checked: input.checked }
            : node.hasAttribute('aria-checked') ? { checked: node.getAttribute('aria-checked') === 'true' } : {}),
          ...(node instanceof HTMLAnchorElement ? { href: node.href } : {}),
        };
    };
    const elements: ReturnType<typeof metadata>[] = [];
    for (const node of document.querySelectorAll<HTMLElement>('body *')) {
      if (['SCRIPT', 'STYLE', 'LINK', 'META'].includes(node.tagName)) continue;
      const native = node.matches('a[href], button, input, select, textarea, [role], [contenteditable="true"], [tabindex]');
      const label = node instanceof HTMLLabelElement && node.control instanceof HTMLInputElement
        && ['checkbox', 'radio'].includes(node.control.type);
      const pointer = (getComputedStyle(node).cursor === 'pointer' || node.hasAttribute('onclick'))
        && Boolean(node.textContent?.trim()) && !Array.from(node.children).some(child =>
          getComputedStyle(child).cursor === 'pointer' && child.textContent?.trim() === node.textContent?.trim());
      if ((!native && !label && !pointer) || !visible(node)) continue;
      const data = metadata(node);
      if (!['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'tab', 'menuitem', 'option', 'switch', 'slider', 'spinbutton'].includes(data.role)) continue;
      if (elements.length >= 100) { truncated = true; break; }
      if (data.label.length > 300) truncated = true;
      elements.push({ ...data, label: data.label.slice(0, 300) });
      nodes.push(node);
    }
    const paginationSelector = '.ant-pagination-next, .ant-pagination-prev, [class*="pagination-next"], [class*="pagination-prev"], [class*="btn-next"], [class*="btn-prev"], .btn-next, .btn-prev, [class*="pagination-page-number-move"], [class*="pagination-move"], [class*="page-move"], [class*="pagination"] [class*="move"], [class*="pagination"] [class*="arrow"], li[title*="下一页"], li[title*="上一页"], button[aria-label*="下一页"], button[aria-label*="上一页"]';
    for (const pNode of document.querySelectorAll<HTMLElement>(paginationSelector)) {
      if (!visible(pNode)) continue;
      if (nodes.includes(pNode) || nodes.some(n => n.contains(pNode) || pNode.contains(n))) continue;
      const data = metadata(pNode);
      data.role = 'button';
      data.group = 'content';
      if (!data.label || /^(图标|button)$/i.test(data.label)) {
        if (/next|下一页|btn-next/i.test(pNode.className) || pNode.matches(':last-child')) data.label = '下一页';
        else if (/prev|上一页|btn-prev/i.test(pNode.className) || pNode.matches(':first-child')) data.label = '上一页';
      }
      if (elements.length >= 100) {
        const replaceIdx = elements.findLastIndex(e => !/下一页|上一页|next|prev/i.test(e.label));
        if (replaceIdx >= 0) {
          elements[replaceIdx] = { ...data, label: data.label.slice(0, 300) };
          nodes[replaceIdx] = pNode;
          truncated = true;
          continue;
        }
      }
      elements.push({ ...data, label: data.label.slice(0, 300) });
      nodes.push(pNode);
    }
    const structure = (() => {
      type NodeEvidence = { tag: string; selector: string; text: string; attributes: Record<string, string> };
      const candidates = new Map<string, { count: number; sample: NodeEvidence[] }>();
      let remaining = 3900;
      for (const node of document.querySelectorAll<HTMLElement>('article, li, tr, [role="listitem"], [class], [data-job-id]')) {
        if (node.closest('header, nav, footer, aside, form, [class*="filter"], [id*="filter"], [role="navigation"], [role="banner"], [role="contentinfo"]')) continue;
        const jobLike = /job|position|vacanc|post|recruit|card|职位|岗位/i.test(
          `${node.className} ${node.id} ${Array.from(node.attributes).map(attr => attr.name).join(' ')} ${node.querySelector('a')?.getAttribute('href') ?? ''}`)
          || (/工作地点|所属业务|岗位职责|任职要求|招聘人数|学历要求/i.test(node.innerText ?? '') && node.children.length >= 2);
        if (!node.getClientRects().length || !(node.innerText ?? node.textContent ?? '').trim()) continue;
        if (!node.matches('a[href]') && !node.querySelector('a[href], h2, h3') && (!jobLike || node.children.length < 2)) continue;
        const selector = node.classList.length ? `${node.tagName.toLowerCase()}${Array.from(node.classList).map(c => `.${CSS.escape(c)}`).join('')}`
          : node.parentElement?.id ? `#${CSS.escape(node.parentElement.id)} > ${node.tagName.toLowerCase()}` : node.tagName.toLowerCase();
        if (selector.length > 1000 || candidates.has(selector)) continue;
        const matches = document.querySelectorAll(selector);
        if (node.querySelector(selector)) continue;
        if (!node.matches('a[href*="position"],a[href*="job"]') && !node.querySelector('h2, h3') && !jobLike) continue;
        if (matches.length < 2 && !node.matches('article, li, tr, [role="listitem"], [data-job-id]')) continue;
        const sample = [node, ...Array.from(node.querySelectorAll<HTMLElement>('*'))
          .filter(element => element.getClientRects().length && !['SCRIPT', 'STYLE'].includes(element.tagName)).slice(0, 12)]
          .map(element => {
            const path: string[] = [];
            for (let current: Element | null = element; current && current !== node; current = current.parentElement) {
              path.unshift(`${current.tagName.toLowerCase()}:nth-child(${Array.from(current.parentElement!.children).indexOf(current) + 1})`);
            }
            return { tag: element.tagName.toLowerCase(), selector: path.join(' > '), text: (element.innerText ?? element.textContent ?? '').trim().slice(0, 100),
              attributes: Object.fromEntries(Array.from(element.attributes).filter(attr =>
                /^(?:id|class|href|title|data-[\w-]+)$/.test(attr.name)).slice(0, 8).map(attr => [attr.name, attr.value.slice(0, 120)])) };
          });
        while (sample.length > 1 && JSON.stringify(sample).length > 1800) sample.pop();
        const evidence = { count: matches.length, sample };
        const size = JSON.stringify({ rowSelector: selector, ...evidence }).length;
        if (size > remaining) continue;
        remaining -= size;
        candidates.set(selector, evidence);
        if (candidates.size >= 4) break;
      }
      return Array.from(candidates, ([rowSelector, evidence]) => ({ rowSelector, ...evidence }));
    })();
    const next = document.querySelector<HTMLElement>('li.atsx-pagination-next, li.ant-pagination-next, button.btn-next');
    const nextHint = next?.getClientRects().length ? Array.from(next.classList).find(c => /(?:pagination|btn)-next$/.test(c)) : undefined;
    const fullText = [document.title, nextHint ? 'nextPageSelector: .' + nextHint : '', structure.length ? 'DOM rowSelector candidates: ' + JSON.stringify(structure) : '',
      document.body.innerText].filter(Boolean).join('\n');
    return { nodes, data: { elements, url: location.href, title: document.title,
      text: fullText.slice(0, 10_000), truncated: truncated || fullText.length > 10_000 } };
  });
  const references: Session['elements'] = new Map();
  const handles: import('playwright-core').JSHandle[] = [snapshot];
  try {
    const properties = await snapshot.getProperties();
    handles.push(...properties.values());
    const data = await properties.get('data')!.jsonValue() as {
      elements: Omit<Extract<GetJobPageOutput, { status: 'SUCCESS' }>['elements'][number], 'elementRef'>[];
      url: string; title: string; text: string; truncated: boolean;
    };
    const nodes = await properties.get('nodes')!.getProperties();
    handles.push(...nodes.values());
    const elements = data.elements.map((data, index) => {
      const handle = nodes.get(String(index))?.asElement() as ElementHandle<HTMLElement> | null;
      if (!handle) throw new Error('SNAPSHOT_NODE_NOT_FOUND');
      const elementRef = randomUUID();
      references.set(elementRef, handle);
      const { href, ...fields } = data;
      const parsedHref = href ? applicationUrlSchema.safeParse(href) : undefined;
      return { elementRef, ...fields, ...(parsedHref?.success ? { href: parsedHref.data } : {}) };
    });
    let safeUrl = data.url;
    try {
      const parsed = new URL(safeUrl);
      if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        parsed.protocol = 'https:';
        safeUrl = parsed.href;
      } else if (parsed.protocol !== 'https:') {
        const fallback = session.page.url();
        if (fallback && fallback.startsWith('https://')) safeUrl = fallback;
        else if (session.snapshotUrl && session.snapshotUrl.startsWith('https://')) safeUrl = session.snapshotUrl;
      } else {
        safeUrl = parsed.href;
      }
    } catch {
      if (session.snapshotUrl) safeUrl = session.snapshotUrl;
    }
    const snapshotRef = randomUUID();
    const result = getJobPageOutputSchema.parse({ status: 'SUCCESS', pageRef, snapshotRef, ...data, url: safeUrl, elements });
    await Promise.all([...session.elements.values()].map(handle => handle.dispose().catch(() => {})));
    session.elements = references;
    session.snapshotRef = snapshotRef;
    session.snapshotUrl = safeUrl;
    return result.status === 'SUCCESS' ? { ...result, url: safeUrl } : result;
  } finally {
    const retained = new Set(session.elements.values());
    await Promise.all(handles.filter(handle => !retained.has(handle as ElementHandle<HTMLElement>)).map(handle => handle.dispose().catch(() => {})));
  }
}

export async function getJobPage(input: GetJobPageInput, batchContext?: BatchContext): Promise<GetJobPageOutput> {
  let pageRef: string | undefined;
  let session: Session | undefined;
  let browser: Browser | undefined;
  let openedSuccessfully = false;
  const signal = batchContext?.signal;
  let cancellation: Promise<void> | undefined;
  const abort = () => {
    cancellation = pageRef ? releaseSession(pageRef) : browser?.close().catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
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
    if (options.action === 'EXTRACT' && batchContext) {
      const saved = await batchContext.store.getJobBatch(batchContext.taskId,
        extractionId(batchContext.taskId, options.pageRef, options.snapshotRef, options.mapping, options.nextPageSelector, options.maxPages));
      if (saved) return batchResult(saved, options.pageRef, options.snapshotRef);
    }
    let forbidden = false;
    if (options.action === 'OPEN') {
      const deadline = Date.now() + options.timeoutMs;
      browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: options.timeoutMs });
      signal?.throwIfAborted();
      const context = await browser.newContext();
      await context.addInitScript(`
        if (typeof globalThis.__name === "undefined") globalThis.__name = function(f) { return f; };
        try {
          const originalGet = URLSearchParams.prototype.get;
          URLSearchParams.prototype.get = function(name) {
            if (name === 'dev') return '0';
            return originalGet.apply(this, arguments);
          };
        } catch {}
      `);
      const page = await context.newPage();
      page.setDefaultTimeout(options.timeoutMs);
      session = { browser, context, page, elements: new Map(), taskId: batchContext?.taskId };
      pageRef = randomUUID();
      sessions.set(pageRef, session);
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) session!.snapshotUrl = undefined;
      });
      signal?.throwIfAborted();
      const response = await page.goto(targetUrl!, {
        waitUntil: 'domcontentloaded', timeout: Math.max(1, deadline - Date.now()),
      });
      forbidden = response?.status() === 403;
      if (!forbidden) {
        await page.waitForFunction(() => Boolean(document.body?.innerText.trim()), undefined,
          { timeout: Math.max(1, deadline - Date.now()) });
        await page.waitForFunction(() => {
          const spinning = document.querySelector(
            '.ant-spin-spinning, .rocket-spin-spinning, [class*="spin-spinning"], [class*="globalLoading"], [class*="loading__"], [class*="loading-container"], [class*="loading-wrapper"], [class*="loading-content"], [class*="loading-block"], [class*="loading-item"], [class*="skeleton"], [role="progressbar"]'
          );
          if (spinning) return false;
          const text = document.body?.innerText ?? '';
          const zeroNotice = /开启新的工作\s*[（(]\s*0\s*[)）]|(?:共\s*0\s*个职位)|(?:找到\s*0\s*条)|(?:0\s*个职位)/i.test(text);
          return !zeroNotice;
        }, undefined, { timeout: Math.min(3500, Math.max(1, deadline - Date.now())) }).catch(() => {});
      }
    } else {
      pageRef = options.pageRef;
      session = sessions.get(pageRef);
      if (!session || session.page.isClosed()) throw new Error('PAGE_REF_NOT_FOUND');
      if (batchContext && session.taskId && session.taskId !== batchContext.taskId) throw new Error('PAGE_TASK_MISMATCH');
      clearTimeout(session.timer);
      const takeover = await detectTakeover(session.page);
      if (takeover) return takeover;
      if (options.action === 'EXTRACT') {
        return await extractBatch(session, pageRef, options.snapshotRef, options.mapping, batchContext, options.nextPageSelector, options.maxPages);
      }
      if (options.action !== 'OBSERVE') {
        const element = session.elements.get(options.elementRef);
        if (!element || !await element.evaluate((node) => node.isConnected).catch(() => false)) throw new Error('ELEMENT_REF_NOT_FOUND');
        if (options.action === 'CLICK') {
          const popup = session.page.waitForEvent('popup', { timeout: 3000 }).catch(() => undefined);
          const [, opened] = await Promise.all([element.click(), popup]);
          if (opened) {
            session.page = opened;
            opened.on('framenavigated', frame => {
              if (frame === opened.mainFrame()) session!.snapshotUrl = undefined;
            });
          }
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
        else {
          try {
            await element.setChecked(options.checked, { timeout: 3000 });
          } catch {
            // 受控复选框与自定义组件弹性点击回退
            const toggled = await element.evaluate((node, targetChecked) => {
              const input = node instanceof HTMLInputElement ? node : node.querySelector('input');
              const label = node.closest('label') || (node.id ? document.querySelector(`label[for="${node.id}"]`) : null);
              const target = label || node;
              if (input) {
                if (input.checked !== targetChecked) {
                  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
                  return true;
                }
              } else {
                target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
                return true;
              }
              return false;
            }, options.checked).catch(() => false);

            if (!toggled) {
              await element.click({ force: true }).catch(() => {});
            }
          }
        }
        await session.page.waitForLoadState('domcontentloaded');
        if (options.action === 'CLICK' || options.action === 'FILL' || options.action === 'SET_CHECKED') {
          // Allow input debounce and the resulting render to finish; no whole-page quiet requirement.
          await session.page.waitForTimeout(800);
          await session.page.waitForFunction(() => Boolean(document.body?.innerText.trim()), undefined,
            { timeout: 3000 });
          await session.page.waitForFunction(() => {
            const spinning = document.querySelector(
              '.ant-spin-spinning, .rocket-spin-spinning, [class*="spin-spinning"], [class*="globalLoading"], [class*="loading__"], [class*="loading-container"], [class*="skeleton"], [role="progressbar"]'
            );
            return !spinning;
          }, undefined, { timeout: 3000 }).catch(() => {});
        }
      }
    }
    const takeover = await detectTakeover(session.page, forbidden);
    if (takeover) return takeover;
    let result: GetJobPageOutput;
    try { result = await captureSnapshot(session, pageRef); }
    catch (error) {
      if (!(error instanceof Error) || !/Execution context was destroyed|Cannot find context with specified id/.test(error.message)) throw error;
      // A redirect can replace the document between evaluateHandle and getProperties.
      // Recapture once from the new document without replaying the user action.
      signal?.throwIfAborted();
      await session.page.waitForLoadState('domcontentloaded', { timeout: 3000 });
      const redirectedTakeover = await detectTakeover(session.page);
      if (redirectedTakeover) return redirectedTakeover;
      result = await captureSnapshot(session, pageRef);
    }
    signal?.throwIfAborted();
    openedSuccessfully = result.status === 'SUCCESS';
    return result;
  } catch (error) {
    if (session && !session.page.isClosed()) {
      const takeover = await detectTakeover(session.page).catch(() => undefined);
      if (takeover) return takeover;
    }
    if (input.action === 'OPEN' && pageRef) await releaseSession(pageRef);
    else if (browser && !session) await browser.close().catch(() => {});
    return getJobPageOutputSchema.parse({
      status: signal?.aborted || (error instanceof Error && error.name === 'TimeoutError') ? 'TIMED_OUT' : 'FAILED',
      error: error instanceof Error ? error.message : '浏览器页面操作失败。',
    });
  } finally {
    signal?.removeEventListener('abort', abort);
    await cancellation;
    if (input.action === 'OPEN' && !openedSuccessfully && pageRef) await releaseSession(pageRef);
    if (pageRef && session && sessions.has(pageRef)) {
      if (session.page.isClosed()) await releaseSession(pageRef);
      else if (!session.taskId) {
        clearTimeout(session.timer);
        const reference = pageRef;
        session.timer = setTimeout(() => { void releaseSession(reference); }, 60_000);
        session.timer.unref();
      }
    }
  }
}

// Serialize file/journal transitions within this process; ownership survives in the store.
const exportLocks = new Map<string, Promise<void>>();

export async function exportJobs(input: ExportJobsInput, context?: BatchContext): Promise<ExportJobsOutput> {
  let unlock: (() => void) | undefined;
  let lockKey: string | undefined;
  let lock: Promise<void> | undefined;
  let temporaryPath: string | undefined;
  try {
    const options = exportJobsInputSchema.parse(input);
    let jobs = options.jobs ?? [];
    let company: string | undefined;
    let batchRefs: string[] | undefined;
    const identities = new Set<string>();
    if (options.batchRefs) {
      if (!context) throw new Error('BATCH_CONTEXT_REQUIRED');
      const referenced = [];
      for (const ref of options.batchRefs) {
        const batch = await context.store.getJobBatch(context.taskId, ref);
        if (!batch || batch.id !== ref || batch.taskId !== context.taskId) throw new Error('BATCH_REF_NOT_FOUND_OR_WRONG_TASK');
        referenced.push(jobBatchSchema.parse(batch));
      }
      company = referenced[0].company;
      if (referenced.some(batch => batch.company !== company)) throw new Error('BATCH_COMPANY_MISMATCH');
      const batches = (await context.store.getJobBatches(context.taskId, company)).map(batch => jobBatchSchema.parse(batch))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      if (batches.some(batch => batch.taskId !== context.taskId || batch.company !== company)) throw new Error('BATCH_SCOPE_MISMATCH');
      batchRefs = [...new Set(batches.map(batch => batch.id))];
      if (options.batchRefs.some(ref => !batchRefs!.includes(ref))) throw new Error('BATCH_COLLECTION_INCOMPLETE');
      jobs = [];
      for (const batch of batches) for (const job of batch.jobs) {
        if (normalizeCompany(job.company) !== normalizeCompany(company)) throw new Error('JOB_COMPANY_MISMATCH');
        const identity = getJobIdentity(job, batch.sourceUrl);
        if (identities.has(identity)) continue;
        identities.add(identity);
        jobs.push(job);
      }
    }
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
    const defaultDir = batchRefs ? resolve(tmpdir(), 'paochi-exports', context!.taskId, fingerprint(company!).slice(0, 16))
      : resolve(tmpdir(), 'paochi-exports');
    const filePath = options.outputPath ? resolve(options.outputPath)
      : resolve(options.exportDir ?? defaultDir, fileName);
    const targetName = basename(filePath);
    if (/[<>:"/\\|?*\x00-\x1f]/.test(targetName) || /[. ]$/.test(targetName) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(targetName)) throw new Error('INVALID_FILE_NAME');
    let content: string;
    if (options.format === 'json') content = JSON.stringify(jobs, null, 2);
    else {
      const columns = Object.keys(rawDiscoveredJobSchema.shape);
      const cell = (value: string | undefined) => `"${(value ?? '').replace(/\\/g, '\\\\')
        .replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, '\\n').replace(/"/g, '""')}"`;
      const rows = jobs.map((job) => {
        const values = new Map(Object.entries(job));
        return columns.map((column) => cell(values.get(column))).join(',');
      });
      content = `\uFEFF${[columns.map(cell).join(','), ...rows].join('\r\n')}\r\n`;
    }
    await mkdir(dirname(filePath), { recursive: true });
    const canonicalPath = resolve(await realpath(dirname(filePath)), targetName);
    lockKey = process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
    const priorLock = exportLocks.get(lockKey);
    lock = new Promise<void>(done => { unlock = done; });
    exportLocks.set(lockKey, lock);
    await priorLock;
    const stored = context ? await context.store.getJobExport(lockKey) : undefined;
    const previous = stored ? jobExportSchema.parse(stored) : undefined;
    if (previous && (previous.filePath !== lockKey || !batchRefs || previous.taskId !== context!.taskId || previous.company !== company)) {
      throw new Error('EXPORT_PATH_SCOPE_MISMATCH');
    }
    let existing: string | undefined;
    try { existing = await readFile(filePath, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const existingDigest = existing === undefined ? undefined : fingerprint(existing);
    let existingIdentities: string[] = [];
    if (batchRefs && existingDigest !== undefined) {
      if (previous && existingDigest === previous.digest) existingIdentities = previous.identities;
      else if (previous?.status === 'PREPARED' && existingDigest === previous.previousDigest) {
        existingIdentities = previous.previousIdentities ?? [];
      } else throw new Error('EXPORT_PATH_UNOWNED_OR_CHANGED');
    }
    if (batchRefs && existingIdentities.some(identity => !identities.has(identity))) throw new Error('EXPORT_COLLECTION_REGRESSION');
    const present = new Set(existingIdentities);
    const addedCount = batchRefs ? [...identities].filter(identity => !present.has(identity)).length : undefined;
    const prepared = batchRefs ? jobExportSchema.parse({ filePath: lockKey, taskId: context!.taskId, company,
      digest: fingerprint(content), identities: [...identities], status: 'PREPARED',
      ...(existingDigest ? { previousDigest: existingDigest, previousIdentities: existingIdentities } : {}) }) : undefined;
    // PREPARED retains the actual pre-write state even when recovering an earlier pending write.
    if (prepared) await context!.store.saveJobExport(prepared, context!.owner);
    if (existing !== content) {
      temporaryPath = resolve(dirname(filePath), `.${targetName}.${randomUUID()}.tmp`);
      await writeFile(temporaryPath, content, { encoding: 'utf8', flag: 'wx' });
      await rename(temporaryPath, filePath);
      temporaryPath = undefined;
    }
    if (prepared) await context!.store.saveJobExport({ ...prepared, status: 'COMMITTED' }, context!.owner);
    return exportJobsOutputSchema.parse({
      status: 'SUCCESS', filePath: batchRefs ? lockKey : filePath, fileName: targetName, format: options.format, count: jobs.length,
      ...(batchRefs ? { addedCount, company, collectionStatus: options.collectionStatus, batchRefs } : { content }),
    });
  } catch (error) {
    return exportJobsOutputSchema.parse({
      status: 'FAILED', error: error instanceof Error ? error.message : '岗位数据导出失败。',
    });
  } finally {
    if (temporaryPath) await unlink(temporaryPath).catch(() => {});
    unlock?.();
    if (lockKey && exportLocks.get(lockKey) === lock) exportLocks.delete(lockKey);
  }
}

export async function readJobDetail(context: BrowserContext, url: string, title: string) {
  const page = await context.newPage();
  try {
    const response = await page.goto(applicationUrlSchema.parse(url), { waitUntil: 'domcontentloaded', timeout: 25000 });
    if (!response?.ok()) throw new Error('详情页访问失败 ' + response?.status());
    await page.waitForFunction(name => {
      const body = document.body?.innerText ?? '';
      return body.replace(/\s/g, '').includes(name.replace(/\s/g, '')) &&
        /职责|要求|工作内容|职位描述|职位介绍|Qualifications|Responsibilities/i.test(body);
    }, title, { timeout: 12000 });
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    const raw = await page.locator('body').innerText();
    const start = raw.search(/^(?:职位介绍|职位描述|工作职责|工作内容|岗位职责|职位职责|岗位描述|Job Description|Responsibilities)\s*[:：]?\s*$/im);
    const content = (start >= 0 ? raw.slice(start) : raw.slice(Math.max(0, raw.indexOf(title) + title.length)))
      .split(/\n\s*(?:投递|立即申请|立即投递|申请职位|职位来源|相关职位|相似职位|推荐职位|分享职位|Apply Now|Similar Jobs)\s*(?:\n|$)/i)[0]!;
    const text = formatJobDetail(content);
    if (text.length < 60 || text.length > 50000 || !/职责|要求|工作内容|职位描述|职位说明|Qualifications|Responsibilities/i.test(text)) {
      throw new Error('岗位详情未完整加载 ' + title);
    }
    return { text, closed: /^(已截止|职位已关闭|已停止招聘|已下架)$/m.test(raw) };
  } finally {
    await page.close();
  }
}
