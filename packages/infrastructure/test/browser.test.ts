import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chromium, type Browser } from 'playwright-core';
import type { JobBatch, JobBatchStorePort, JobExport, JobExtraction } from '@paochi/contracts';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportJobsInput, GetJobPageInput, RawDiscoveredJob, WebSearchInput, WebSearchOutput } from '@paochi/contracts';
import { webSearchOutputSchema } from '@paochi/contracts';
import * as browserModule from '../src/browser.js';
import { exportJobs, getJobPage } from '../src/browser.js';

vi.mock('node:fs/promises', { spy: true });

// 严格遵守规范：测试超前于源码与依赖容缺原则，webSearch 契约函数必须由 browser.ts 实现并导出
const { webSearch } = browserModule as unknown as {
  webSearch: (input: WebSearchInput) => Promise<WebSearchOutput>;
};

describe('page batches: controlled DOM extraction and cumulative export', () => {
  const taskId = randomUUID();
  const batches = new Map<string, JobBatch>();
  const exports = new Map<string, JobExport>();
  const store: JobBatchStorePort = {
    async saveJobBatch(batch) { batches.set(batch.id, structuredClone(batch)); },
    async getJobBatch(task, ref) { const batch = batches.get(ref); return batch?.taskId === task ? batch : undefined; },
    async getJobBatches(task, company) { return [...batches.values()].filter(b => b.taskId === task && b.company === company); },
    async getJobExport(path) { return structuredClone(exports.get(path)); },
    async saveJobExport(record) { exports.set(record.filePath, structuredClone(record)); },
  };
  const context = { taskId, store };
  const outputDir = resolve(__dirname, `output_test_batches_${randomUUID()}`);
  const browsers: Browser[] = [];
  const launchBrowser = chromium.launch.bind(chromium);
  const mapping: JobExtraction = {
    rowSelector: '.job-row', company: 'ACME', fields: {
      platformJobId: { selector: '', attribute: 'data-job-id' },
      title: { selector: 'h2' }, url: { selector: 'a', attribute: 'href' },
      location: { selector: '.location' },
    },
  };
  let html: string;
  const rows = (start: number, count: number) => `<h1>Acme</h1><main>${Array.from({ length: count }, (_, i) =>
    `<article class="job-row" data-job-id="job-${start + i}"><h2>Engineer ${start + i}</h2><a href="/jobs/${start + i}">Details</a></article>`).join('')}</main>`;
  beforeEach(() => {
    batches.clear();
    exports.clear();
    html = rows(1, 30);
    vi.spyOn(chromium, 'launch').mockImplementation(async options => {
      const browser = await launchBrowser(options);
      browsers.push(browser);
      const newContext = browser.newContext.bind(browser);
      vi.spyOn(browser, 'newContext').mockImplementation(async options => {
        const ctx = await newContext(options);
        await ctx.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
        return ctx;
      });
      return browser;
    });
  });
  afterEach(async () => {
    await Promise.all(browsers.splice(0).map(browser => browser.close()));
    vi.restoreAllMocks();
    if (existsSync(outputDir)) rmSync(outputDir, { recursive: true, force: true });
  });
  async function open() {
    const snapshot = await getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs' });
    expect(snapshot.status).toBe('SUCCESS');
    if (snapshot.status !== 'SUCCESS') throw new Error(JSON.stringify(snapshot));
    return snapshot;
  }
  async function extract() {
    const snapshot = await open();
    const result = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef,
      snapshotRef: snapshot.snapshotRef!, mapping }, context);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS' || !result.batch) throw new Error(JSON.stringify(result));
    return result.batch;
  }
  it('extracts all 30 rows, persists first, and exposes selectors/data attributes without returning all jobs', async () => {
    const snapshot = await open();
    expect(snapshot.snapshotRef).toBeTruthy();
    expect(snapshot.elements.find(el => el.role === 'link')?.selector).toBeTruthy();
    expect(snapshot.text).toContain('.job-row');
    expect(snapshot.text).toContain('data-job-id');
    const hints = JSON.parse(snapshot.text.split('\n').find(line => line.startsWith('DOM rowSelector candidates: '))!.slice('DOM rowSelector candidates: '.length));
    const rowHint = hints.find((hint: { rowSelector: string }) => hint.rowSelector === 'article.job-row');
    expect(rowHint.sample.find((node: { tag: string }) => node.tag === 'h2')).toMatchObject({ selector: 'h2:nth-child(1)', text: 'Engineer 1' });
    expect(rowHint.sample[0]).toMatchObject({ selector: '', attributes: { 'data-job-id': 'job-1' } });
    const result = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef,
      snapshotRef: snapshot.snapshotRef!, mapping }, context);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;
    expect(result.batch).toMatchObject({ count: 30, matchedCount: 30, rejectedCount: 0 });
    expect(result.batch!.preview).toHaveLength(3);
    expect(result).not.toHaveProperty('jobs');
    expect(result.text).not.toContain('Engineer 30');
    const batch = batches.get(result.batch!.batchRef)!;
    expect(batch.taskId).toBe(taskId);
    expect(batch.jobs).toHaveLength(30);
    expect(batch.jobs[29]).toMatchObject({ platformJobId: 'job-30', url: 'https://careers.example.test/jobs/30' });
    expect(batch.jobs[0]).not.toHaveProperty('location');
    expect(batch.jobs[0].rawSnippet).toContain('Engineer 1');
  });
  it('accepts rows without making IDs, rejects missing titles and bounds error receipts', async () => {
    html = rows(1, 2) + '<article class="job-row"><h2>Missing ID</h2></article>'.repeat(7)
      + '<article class="job-row" data-job-id="blank"><h2> </h2></article>'.repeat(7);
    const batch = await extract();
    expect(batch).toMatchObject({ count: 9, matchedCount: 16, rejectedCount: 7 });
    expect(batch.errors).toHaveLength(5);
    expect(batches.get(batch.batchRef)!.jobs[2]).not.toHaveProperty('platformJobId');
  });
  it('keeps row evidence compact and excludes repeated navigation items', async () => {
    html = `<nav><ul>${Array.from({ length: 10 }, (_, i) => `<li class="nav-item"><a href="/nav/${i}">Navigation ${i}</a></li>`).join('')}</ul></nav>` + rows(1, 30);
    const snapshot = await open();
    const line = snapshot.text.split('\n').find(line => line.startsWith('DOM rowSelector candidates: '))!;
    expect(line.length).toBeLessThanOrEqual(4000);
    const hints = JSON.parse(line.slice('DOM rowSelector candidates: '.length));
    expect(hints.length).toBeLessThanOrEqual(4);
    expect(hints.map((hint: { rowSelector: string }) => hint.rowSelector)).toEqual(['article.job-row']);
    expect(hints[0].sample.find((node: { tag: string }) => node.tag === 'h2').text).toBe('Engineer 1');
  });
  it('rejects superseded snapshot references and extracts current rows despite live DOM changes', async () => {
    const snapshot = await open();
    const fresh = await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef });
    expect(fresh.status).toBe('SUCCESS');
    if (fresh.status !== 'SUCCESS') return;
    expect(fresh.snapshotRef).toBeTruthy();
    expect(fresh.snapshotRef).not.toBe(snapshot.snapshotRef);
    const old = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef,
      snapshotRef: snapshot.snapshotRef!, mapping }, context);
    expect(old.status).toBe('FAILED');
    if (old.status === 'FAILED') expect(old.error).toContain('STALE_SNAPSHOT_REF');
    await browsers[0].contexts()[0].pages()[0].locator('main').evaluate(node => { node.innerHTML = '<p>next page</p>'; });
    const changed = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef,
      snapshotRef: fresh.snapshotRef!, mapping }, context);
    expect(changed).toMatchObject({ status: 'SUCCESS', batch: { count: 0 } });
    expect(batches.size).toBe(1);
  });
  it('recaptures once when navigation destroys the snapshot execution context', async () => {
    const snapshot = await open();
    const page = browsers.at(-1)!.contexts()[0].pages()[0];
    const evaluate = page.evaluateHandle.bind(page);
    vi.spyOn(page, 'evaluateHandle').mockImplementationOnce(async (...args: Parameters<typeof page.evaluateHandle>) => {
      const handle = await evaluate(...args);
      vi.spyOn(handle, 'getProperties').mockRejectedValueOnce(new Error('Execution context was destroyed, most likely because of a navigation'));
      return handle;
    });
    const result = await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef });
    expect(result.status).toBe('SUCCESS');
    if (result.status === 'SUCCESS') expect(result.snapshotRef).not.toBe(snapshot.snapshotRef);
  });
  it('exposes job cards with div titles and no anchors or heading tags', async () => {
    html = '<h1>Acme</h1><ul>' + Array.from({length: 3}, (_, i) =>
      `<li class="post_box"><div class="post_title">实习开发 ${i}</div><div>实习 | 北京</div></li>`).join('') + '</ul>';
    const snapshot = await open();
    expect(snapshot.text).toContain('li.post_box');
    expect(snapshot.text).toContain('post_title');
    const result = await getJobPage({action:'EXTRACT',pageRef:snapshot.pageRef,snapshotRef:snapshot.snapshotRef!,
      mapping:{company:'ACME',rowSelector:'li.post_box',fields:{title:{selector:'.post_title'}}}}, context);
    expect(result.status).toBe('SUCCESS');
    if (result.status === 'SUCCESS') expect(result.batch?.count).toBe(3);
  });
  it('captures cards containing SVG icons without reading missing innerText', async () => {
    html = rows(1, 2).replace('</h2>', '</h2><svg width="16" height="16"><path d="M0 0h16v16H0z" /></svg>');
    const snapshot = await open();
    expect(snapshot.text).toContain('article.job-row');
  });
  it('observes and extracts an actively ticking page without waiting for DOM silence', async () => {
    html = rows(1, 120) + '<div id="clock"></div><script>setInterval(() => document.querySelector("#clock").textContent = String(performance.now()), 5)</script>';
    const snapshot = await open();
    expect(snapshot.elements).toHaveLength(100);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.text.length).toBeLessThanOrEqual(10000);
    const result = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping }, context);
    expect(result).toMatchObject({ status: 'SUCCESS', batch: { count: 120 } });
  });
  it('rejects navigation since observation even when the destination has matching rows', async () => {
    const snapshot = await open();
    await browsers[0].contexts()[0].pages()[0].goto('https://careers.example.test/other');
    expect(await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping }, context))
      .toMatchObject({ status: 'FAILED', error: expect.stringContaining('STALE_SNAPSHOT') });
  });
  it('retains task pages beyond a minute and releases only that task idempotently', async () => {
    const snapshot = await getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs' }, context);
    expect(snapshot.status).toBe('SUCCESS');
    if (snapshot.status !== 'SUCCESS') return;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef }, context);
      await vi.advanceTimersByTimeAsync(61000);
    } finally { vi.useRealTimers(); }
    expect(browsers[0].isConnected()).toBe(true);
    await browserModule.releaseTaskPages(randomUUID());
    expect(browsers[0].isConnected()).toBe(true);
    await browserModule.releaseTaskPages(taskId);
    await browserModule.releaseTaskPages(taskId);
    expect(browsers[0].isConnected()).toBe(false);
  });
  it('releases a failed OPEN that requires takeover', async () => {
    html = '<h1>Security check</h1>';
    expect(await getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs' }, context))
      .toMatchObject({ status: 'NEED_TAKEOVER' });
    expect(browsers[0].isConnected()).toBe(false);
  });
  it('releases only selected page refs belonging to the task', async () => {
    const first = await getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs' }, context);
    const retained = await getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs' }, context);
    const otherTaskId = randomUUID();
    const other = await getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs' }, { ...context, taskId: otherTaskId });
    expect(first.status).toBe('SUCCESS');
    expect(retained.status).toBe('SUCCESS');
    expect(other.status).toBe('SUCCESS');
    if (first.status !== 'SUCCESS' || retained.status !== 'SUCCESS' || other.status !== 'SUCCESS') return;
    await browserModule.releaseTaskPages(taskId, []);
    expect(browsers.every(browser => browser.isConnected())).toBe(true);
    await browserModule.releaseTaskPages(taskId, [first.pageRef, first.pageRef, other.pageRef, 'missing']);
    expect(browsers[0].isConnected()).toBe(false);
    expect(browsers[1].isConnected()).toBe(true);
    expect(browsers[2].isConnected()).toBe(true);
    await browserModule.releaseTaskPages(taskId, [first.pageRef]);
    await browserModule.releaseTaskPages(taskId);
    expect(browsers[1].isConnected()).toBe(false);
    expect(browsers[2].isConnected()).toBe(true);
    await browserModule.releaseTaskPages(otherTaskId);
    expect(browsers[2].isConnected()).toBe(false);
  });
  it('rejects reloading the same URL since observation', async () => {
    const snapshot = await open();
    await browsers[0].contexts()[0].pages()[0].reload();
    expect(await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping }, context))
      .toMatchObject({ status: 'FAILED' });
  });
  it('cancels an in-progress OPEN and closes its browser', async () => {
    html = '<body></body>';
    const controller = new AbortController();
    const pending = getJobPage({ action: 'OPEN', url: 'https://careers.example.test/jobs', timeoutMs: 10000 }, { ...context, signal: controller.signal });
    await vi.waitFor(() => expect(browsers[0]?.contexts()[0]?.pages().length).toBe(1), { timeout: 5000 });
    controller.abort();
    expect(await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('still running'), 2000))])).toMatchObject({ status: 'TIMED_OUT' });
    expect(browsers[0].isConnected()).toBe(false);
  });
  it('keeps legacy ID identity bytes compatible with prior export journals', () => {
    expect(browserModule.getJobIdentity({ company: 'ＡＣＭＥ  ', title: 'Engineer', platformJobId: '42', url: 'https://careers.example.test/jobs/42' }, 'https://other.example.test'))
      .toBe('["acme","https://careers.example.test","42"]');
  });
  it('keeps an initially independent page after EXTRACT binds its task, and rejects a different task', async () => {
    const snapshot = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping }, context))
        .toMatchObject({ status: 'SUCCESS' });
      await vi.advanceTimersByTimeAsync(61000);
    } finally { vi.useRealTimers(); }
    expect(await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef }, context)).toMatchObject({ status: 'SUCCESS' });
    expect(await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef }, { ...context, taskId: randomUUID() }))
      .toMatchObject({ status: 'FAILED', error: 'PAGE_TASK_MISMATCH' });
  });
  it('expires an independent page after inactivity', async () => {
    const snapshot = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef });
      await vi.advanceTimersByTimeAsync(61000);
    } finally { vi.useRealTimers(); }
    expect(await getJobPage({ action: 'OBSERVE', pageRef: snapshot.pageRef })).toMatchObject({ status: 'FAILED', error: 'PAGE_REF_NOT_FOUND' });
  });
  it('preserves label-controlled radio and checkbox interactions with hidden native controls', async () => {
    html = '<h1>ACME</h1><input id="remote" type="checkbox" style="display:none"><label for="remote">Remote</label>'
      + '<input id="intern" type="radio" name="type" style="display:none"><label for="intern">Intern</label>';
    let snapshot = await open();
    for (const [role, label] of [['checkbox', 'Remote'], ['radio', 'Intern']]) {
      const element = snapshot.elements.find(el => el.role === role && el.label === label)!;
      expect(element).toMatchObject({ checked: false, enabled: true });
      const result = await getJobPage({ action: 'SET_CHECKED', pageRef: snapshot.pageRef, elementRef: element.elementRef, checked: true });
      expect(result.status).toBe('SUCCESS');
      if (result.status !== 'SUCCESS') return;
      expect(result.elements.find(el => el.role === role && el.label === label)?.checked).toBe(true);
      snapshot = result;
    }
  });
  it('returns the updated list after a debounced search while unrelated content keeps ticking', async () => {
    html = rows(1, 1) + '<input type="search" aria-label="Search"><div id="clock"></div><script>'
      + 'setInterval(() => document.querySelector("#clock").textContent = String(performance.now()), 5);'
      + 'document.querySelector("input").addEventListener("keydown", e => { if(e.key === "Enter") setTimeout(() => document.querySelector("h2").textContent = "Filtered Engineer", 200); });</script>';
    const snapshot = await open();
    const input = snapshot.elements.find(el => el.role === 'textbox')!;
    const result = await getJobPage({ action: 'FILL', pageRef: snapshot.pageRef, elementRef: input.elementRef, value: 'filtered' });
    expect(result).toMatchObject({ status: 'SUCCESS', text: expect.stringContaining('Filtered Engineer') });
  });
  it('deduplicates ID-less jobs by real URL or normalized title without merging distinct positions', async () => {
    html = '<meta charset="utf-8"><h1>ACME</h1><article class="job-row"><h2>Engineer</h2><a href="/jobs/a">Details</a></article>'
      + '<article class="job-row"><h2>Engineer</h2><a href="/jobs/b">Details</a></article>'
      + '<article class="job-row"><h2>ＡＩ　 Engineer</h2></article>'
      + '<article class="job-row"><h2>AI Engineer</h2></article>'
      + '<article class="job-row"><h2>Designer</h2></article>';
    const batch = await extract();
    const outputPath = resolve(outputDir, 'without-ids.json');
    expect(await exportJobs({ batchRefs: [batch.batchRef], format: 'json', outputPath }, context))
      .toMatchObject({ status: 'SUCCESS', count: 4, addedCount: 4 });
    expect(JSON.parse(readFileSync(outputPath, 'utf8')).every((job: RawDiscoveredJob) => !('platformJobId' in job))).toBe(true);
    expect(await exportJobs({ batchRefs: [batch.batchRef], format: 'json', outputPath }, context))
      .toMatchObject({ status: 'SUCCESS', count: 4, addedCount: 0 });
  });
  it('ignores unrelated head scripts and animation styles while retaining page-data validation', async () => {
    const snapshot = await open();
    await browsers[0].contexts()[0].pages()[0].evaluate(() => {
      const script = document.createElement('script'); script.textContent = '/* analytics tick */'; document.head.append(script);
      document.querySelector('main')!.setAttribute('style', 'transform: translateX(1px)');
    });
    const result = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping }, context);
    expect(result).toMatchObject({ status: 'SUCCESS', batch: { count: 30 } });
  });
  it('does not export hidden template rows or explicitly closed jobs', async () => {
    html = rows(1, 2) + '<article class="job-row" data-job-id="hidden" hidden><h2>Hidden template</h2></article>'
      + '<article class="job-row" data-job-id="closed"><h2>Intern</h2><p>no longer accepting applications</p></article>';
    const batch = await extract();
    expect(batch).toMatchObject({ count: 2, matchedCount: 3, rejectedCount: 1 });
  });
  it('replays a saved extraction after the browser disappears, without creating another batch', async () => {
    const snapshot = await open();
    const input = { action: 'EXTRACT' as const, pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping };
    const first = await getJobPage(input, context);
    expect(first.status).toBe('SUCCESS');
    await browsers[0].close();
    const replay = await getJobPage(input, context);
    expect(replay).toMatchObject({ status: 'SUCCESS' });
    if (first.status === 'SUCCESS' && replay.status === 'SUCCESS') expect(replay.batch).toEqual(first.batch);
    expect(batches.size).toBe(1);
  });
  it('requires context, page company evidence, valid CSS and declarative attributes; store errors produce no receipt', async () => {
    const snapshot = await open();
    const input = { action: 'EXTRACT' as const, pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping };
    expect((await getJobPage(input)).status).toBe('FAILED');
    for (const invalid of [
      { ...mapping, company: 'Unknown employer' },
      { ...mapping, rowSelector: 'document.body.remove()' },
      { ...mapping, fields: { ...mapping.fields, platformJobId: { selector: '', attribute: 'onclick' } } },
    ]) expect((await getJobPage({ ...input, mapping: invalid }, context)).status).toBe('FAILED');
    expect((await getJobPage(input, { taskId, store: { ...store, async saveJobBatch() { throw new Error('disk full'); } } })).status).toBe('FAILED');
    expect(batches.size).toBe(0);
  });
  it.each(['json', 'csv'] as const)('accumulates two pages, deduplicates and replays %s with zero added rows', async format => {
    const first = await extract();
    const outputPath = resolve(outputDir, `${randomUUID()}.${format}`);
    const firstExport = await exportJobs({ batchRefs: [first.batchRef], format, outputPath }, context);
    expect(firstExport).toMatchObject({ status: 'SUCCESS', count: 30, addedCount: 30, company: 'ACME', batchRefs: [first.batchRef] });
    html = rows(26, 10);
    const second = await extract();
    const secondExport = await exportJobs({ batchRefs: [second.batchRef], format, outputPath, collectionStatus: 'COMPLETE' }, context);
    expect(secondExport).toMatchObject({ status: 'SUCCESS', count: 35, addedCount: 5, company: 'ACME', collectionStatus: 'COMPLETE' });
    if (secondExport.status !== 'SUCCESS') return;
    expect(secondExport.batchRefs).toEqual([first.batchRef, second.batchRef]);
    expect(secondExport).not.toHaveProperty('content');
    const content = readFileSync(outputPath, 'utf8');
    const replay = await exportJobs({ batchRefs: [first.batchRef], format, outputPath }, context);
    expect(replay).toMatchObject({ status: 'SUCCESS', count: 35, addedCount: 0 });
    expect(readFileSync(outputPath, 'utf8')).toBe(content);
  });
  it('rejects cross-task refs, mixed company refs and different task output ownership without touching the file', async () => {
    const first = await extract();
    const outputPath = resolve(outputDir, `${randomUUID()}.json`);
    expect((await exportJobs({ batchRefs: [first.batchRef], outputPath }, { ...context, taskId: randomUUID() })).status).toBe('FAILED');
    expect((await exportJobs({ batchRefs: [first.batchRef], outputPath })).status).toBe('FAILED');
    expect((await exportJobs({ batchRefs: [first.batchRef], outputPath }, context)).status).toBe('SUCCESS');
    const content = readFileSync(outputPath, 'utf8');
    const other = { ...batches.get(first.batchRef)!, id: randomUUID(), taskId: randomUUID() };
    batches.set(other.id, other);
    expect((await exportJobs({ batchRefs: [other.id], outputPath }, { ...context, taskId: other.taskId })).status).toBe('FAILED');
    const company = { ...other, id: randomUUID(), taskId, company: 'Other' };
    batches.set(company.id, company);
    expect((await exportJobs({ batchRefs: [first.batchRef, company.id], outputPath }, context)).status).toBe('FAILED');
    expect(readFileSync(outputPath, 'utf8')).toBe(content);
  });
  it('rejects script properties instead of silently stripping executable mapping input', async () => {
    const snapshot = await open();
    for (const invalid of [
      { ...mapping, script: 'document.body.remove()' },
      { ...mapping, fields: { ...mapping.fields, title: { selector: 'h2', script: 'alert(1)' } } },
    ]) {
      const result = await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef,
        snapshotRef: snapshot.snapshotRef!, mapping: invalid }, context);
      expect(result.status).toBe('FAILED');
    }
    expect(batches.size).toBe(0);
  });
  it('does not mark failed atomic exports successful, and refuses unknown or externally modified files', async () => {
    const batch = await extract();
    const outputPath = resolve(outputDir, `${randomUUID()}.json`);
    const rename = vi.spyOn(fsPromises, 'rename').mockRejectedValueOnce(new Error('rename denied'));
    expect((await exportJobs({ batchRefs: [batch.batchRef], outputPath, format: 'json' }, context)).status).toBe('FAILED');
    expect(existsSync(outputPath)).toBe(false);
    expect(readdirSync(outputDir)).toEqual([]);
    rename.mockRestore();
    expect(await exportJobs({ batchRefs: [batch.batchRef], outputPath, format: 'json' }, context))
      .toMatchObject({ status: 'SUCCESS', addedCount: 30 });
    const unknownPath = resolve(outputDir, 'unknown.json');
    writeFileSync(unknownPath, readFileSync(outputPath));
    expect((await exportJobs({ batchRefs: [batch.batchRef], outputPath: unknownPath, format: 'json' }, context)).status).toBe('FAILED');
    writeFileSync(outputPath, 'externally edited');
    expect((await exportJobs({ batchRefs: [batch.batchRef], outputPath, format: 'json' }, context)).status).toBe('FAILED');
    expect(readFileSync(outputPath, 'utf8')).toBe('externally edited');
  });
  it('keeps equal platform IDs on different origins and rejects store scope leakage', async () => {
    html = rows(1, 1);
    const receipt = await extract();
    const original = batches.get(receipt.batchRef)!;
    const otherOrigin = { ...original, id: randomUUID(), sourceUrl: 'https://second.example/jobs',
      jobs: [{ ...original.jobs[0], url: 'https://second.example/jobs/1' }] };
    batches.set(otherOrigin.id, otherOrigin);
    const outputPath = resolve(outputDir, `${randomUUID()}.json`);
    expect(await exportJobs({ batchRefs: [receipt.batchRef], outputPath, format: 'json' }, context))
      .toMatchObject({ status: 'SUCCESS', count: 2, addedCount: 2 });
    const leakedStore = { ...store, async getJobBatches() { return [{ ...original, taskId: randomUUID() }]; } };
    expect((await exportJobs({ batchRefs: [receipt.batchRef], outputPath }, { taskId, store: leakedStore })).status).toBe('FAILED');
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toHaveLength(2);
  });
  it.each(['before rename', 'after rename'] as const)('recovers durable PREPARED journal %s across module restart', async crash => {
    html = rows(1, 1);
    const receipt = await extract();
    const outputPath = resolve(outputDir, `${randomUUID()}.json`);
    const input = { batchRefs: [receipt.batchRef], outputPath, format: 'json' as const };
    expect(await exportJobs(input, context)).toMatchObject({ status: 'SUCCESS', count: 1, addedCount: 1 });
    expect([...exports.values()][0]?.status).toBe('COMMITTED');
    const original = batches.get(receipt.batchRef)!;
    const next = { ...original, id: randomUUID(), createdAt: new Date(Date.now() + 1000).toISOString(),
      jobs: [{ ...original.jobs[0], platformJobId: 'job-2', title: 'Engineer 2', url: 'https://careers.example.test/jobs/2' }] };
    batches.set(next.id, next);
    const renameFailure = crash === 'before rename' ? vi.spyOn(fsPromises, 'rename').mockRejectedValueOnce(new Error('crash before rename')) : undefined;
    const failingStore = { ...store, async saveJobExport(record: JobExport) {
      if (crash === 'after rename' && record.status === 'COMMITTED') throw new Error('crash after rename');
      await store.saveJobExport(record);
    } };
    expect((await exportJobs(input, { taskId, store: failingStore })).status).toBe('FAILED');
    renameFailure?.mockRestore();
    const pending = [...exports.values()][0];
    expect(pending).toMatchObject({ status: 'PREPARED', taskId, company: 'ACME' });
    expect(pending.identities).toHaveLength(2);
    expect(pending.previousIdentities).toHaveLength(1);
    expect(pending.previousDigest).toBeTruthy();
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toHaveLength(crash === 'before rename' ? 1 : 2);
    vi.resetModules();
    const restarted = await import('../src/browser.js');
    expect(await restarted.exportJobs(input, context)).toMatchObject({ status: 'SUCCESS', count: 2,
      addedCount: crash === 'before rename' ? 1 : 0, batchRefs: [receipt.batchRef, next.id] });
    expect([...exports.values()][0].status).toBe('COMMITTED');
    vi.resetModules();
    expect(await (await import('../src/browser.js')).exportJobs(input, context))
      .toMatchObject({ status: 'SUCCESS', count: 2, addedCount: 0 });
  });
  it('does not touch the output if PREPARED journal persistence fails', async () => {
    const receipt = await extract();
    const outputPath = resolve(outputDir, `${randomUUID()}.json`);
    const failingStore = { ...store, async saveJobExport() { throw new Error('journal unavailable'); } };
    expect((await exportJobs({ batchRefs: [receipt.batchRef], outputPath }, { taskId, store: failingStore })).status).toBe('FAILED');
    expect(existsSync(outputPath)).toBe(false);
    expect(exports.size).toBe(0);
  });
  it.each(['heading', 'title', 'logo'] as const)('accepts an observed brand in a %s without relying on the domain', async evidence => {
    const evidenceHtml = evidence === 'heading' ? '<h1>ACME 招聘</h1>'
      : evidence === 'title' ? '<title>ACME Careers</title>' : '<img alt="Acme logo" width="40" height="40">';
    html = rows(1, 1).replace('<h1>Acme</h1>', evidenceHtml);
    expect(await extract()).toMatchObject({ count: 1 });
  });
  it('does not accept a different brand sharing an ASCII prefix', async () => {
    html = rows(1, 1).replace('<h1>Acme</h1>', '<h1>Acmevil 招聘</h1>');
    const snapshot = await open();
    expect(await getJobPage({ action: 'EXTRACT', pageRef: snapshot.pageRef, snapshotRef: snapshot.snapshotRef!, mapping }, context))
      .toMatchObject({ status: 'FAILED', error: 'COMPANY_NOT_EVIDENCED' });
  });
});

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

        // 5. 飞书 ATS 骨架态与零岗防抖靶场：初次加载为 loading 与开启新的工作（0），延迟后变为开启新的工作（566）
        if (url.pathname === '/feishu-skeleton') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>飞书ATS靶场 - 校园招聘</title></head>
              <body>
                <header><h1>飞书招聘</h1></header>
                <div id="container">
                  <div class="globalLoading__4ad811">开启新的工作（0）</div>
                </div>
                <script>
                  setTimeout(() => {
                    document.getElementById('container').innerHTML = '<h2>开启新的工作（566）</h2><div class="job-item"><h3>算法实习生</h3><p>地点：北京</p></div>';
                  }, 400);
                </script>
              </body>
            </html>
          `);
          return;
        }

        // 6. 百度 Brick UI 异构纯图标分页靶场：前置 110 个可交互元素触发 100 元素截断，底部分页为无文字纯 SVG 按钮
        if (url.pathname === '/brick-pagination') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          const dummyButtons = Array.from({ length: 110 }, (_, i) => `<button class="card-btn">操作${i}</button>`).join('');
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>百度Brick UI靶场</title></head>
              <body>
                <div class="job-list">${dummyButtons}</div>
                <div class="brick-pagination">
                  <div class="brick-pagination-inner">
                    <div class="brick-pagination-page-number">
                      <button disabled="" class="brick-button brick-pagination-page-number-move brick-button-disabled brick-button-icon-only">
                        <i class="brick-icon"><svg><path d="M543 31z"></path></svg></i>
                      </button>
                      <button class="brick-button brick-pagination-page-number-item">1</button>
                      <button class="brick-button brick-pagination-page-number-item">2</button>
                      <button class="brick-button brick-pagination-page-number-move brick-button-icon-only">
                        <i class="brick-icon"><svg><path d="M225 737z"></path></svg></i>
                      </button>
                    </div>
                  </div>
                </div>
              </body>
            </html>
          `);
          return;
        }

        // 7. 腾讯 Element UI 分页靶场：包含 .btn-next 与 .btn-prev 纯图标按钮
        if (url.pathname === '/element-pagination') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          const dummyButtons = Array.from({ length: 110 }, (_, i) => `<button class="card-btn">岗位${i}</button>`).join('');
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>Element UI分页靶场</title></head>
              <body>
                <div class="job-list">${dummyButtons}</div>
                <div class="el-pagination">
                  <button type="button" disabled="disabled" class="btn-prev"><i class="el-icon el-icon-arrow-left"></i></button>
                  <ul class="el-pager"><li class="number active">1</li><li class="number">2</li></ul>
                  <button type="button" class="btn-next"><i class="el-icon el-icon-arrow-right"></i></button>
                </div>
              </body>
            </html>
          `);
          return;
        }

        // 8. 自动跨页翻页提取靶场
        if (url.pathname === '/multi-page-jobs') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!DOCTYPE html>
            <html>
              <head><title>小米 招聘官网</title></head>
              <body>
                <h1>小米</h1>
                <div id="list">
                  <div class="job"><span class="title">岗位1</span></div>
                  <div class="job"><span class="title">岗位2</span></div>
                </div>
                <button id="next-page" class="btn-next">下一页</button>
                <script>
                  let page = 1;
                  document.getElementById('next-page').addEventListener('click', () => {
                    page++;
                    if (page === 2) {
                      document.getElementById('list').innerHTML = '<div class="job"><span class="title">岗位3</span></div><div class="job"><span class="title">岗位4</span></div>';
                    } else if (page === 3) {
                      document.getElementById('list').innerHTML = '<div class="job"><span class="title">岗位5</span></div>';
                      document.getElementById('next-page').setAttribute('disabled', 'disabled');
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

  it('TC-PAGE-10 (骨架态与零岗防抖): 遇到飞书ATS loading 或初次零岗占位文案时，等待异步刷新完成', async () => {
    const pageUrl = `${baseUrl}/feishu-skeleton`;
    const res = await getJobPage({ action: 'OPEN', url: pageUrl, timeoutMs: 15000 });
    expect(res.status).toBe('SUCCESS');
    if (res.status === 'SUCCESS') {
      expect(res.text).toContain('开启新的工作（566）');
      expect(res.text).toContain('算法实习生');
    }
  }, 20000);

  it('TC-PAGE-11 (截断保全与位置语义识别): 面对超过100元素截断与无文字纯图标分页按钮时，成功置换并识别上下页', async () => {
    const pageUrl = `${baseUrl}/brick-pagination`;
    const res = await getJobPage({ action: 'OPEN', url: pageUrl, timeoutMs: 15000 });
    expect(res.status).toBe('SUCCESS');
    if (res.status === 'SUCCESS') {
      expect(res.truncated).toBe(true);
      expect(res.elements.length).toBeLessThanOrEqual(100);

      const nextBtn = res.elements.find((e) => e.label === '下一页');
      expect(nextBtn).toBeDefined();
      expect(nextBtn?.role).toBe('button');
      expect(nextBtn?.enabled).toBe(true);

      const prevBtn = res.elements.find((e) => e.label === '上一页');
      expect(prevBtn).toBeDefined();
      expect(prevBtn?.role).toBe('button');
      expect(prevBtn?.enabled).toBe(false);
    }
  }, 20000);

  it('TC-PAGE-12 (Element UI 分页按钮识别): 面对 Element UI 框架的 .btn-next 与 .btn-prev 纯图标分页按钮，准确识别上下页', async () => {
    const pageUrl = `${baseUrl}/element-pagination`;
    const res = await getJobPage({ action: 'OPEN', url: pageUrl, timeoutMs: 15000 });
    expect(res.status).toBe('SUCCESS');
    if (res.status === 'SUCCESS') {
      expect(res.truncated).toBe(true);

      const nextBtn = res.elements.find((e) => e.label === '下一页');
      expect(nextBtn).toBeDefined();
      expect(nextBtn?.role).toBe('button');
      expect(nextBtn?.enabled).toBe(true);

      const prevBtn = res.elements.find((e) => e.label === '上一页');
      expect(prevBtn).toBeDefined();
      expect(prevBtn?.role).toBe('button');
      expect(prevBtn?.enabled).toBe(false);
    }
  }, 20000);

  it('TC-PAGE-15 (自动跨页翻页提取): 在 EXTRACT 时提供 nextPageSelector，驱动底层自动连续翻页合并批次', async () => {
    const openRes = await getJobPage({
      action: 'OPEN',
      url: `${baseUrl}/multi-page-jobs`,
    });
    expect(openRes.status).toBe('SUCCESS');
    if (openRes.status !== 'SUCCESS') return;

    const fakeTaskId = randomUUID();
    const fakeStore = {
      saveJobBatch: vi.fn().mockResolvedValue(undefined),
      getJobBatch: vi.fn(),
      getJobBatches: vi.fn().mockResolvedValue([]),
    };

    const extractRes = await getJobPage({
      action: 'EXTRACT',
      pageRef: openRes.pageRef,
      snapshotRef: openRes.snapshotRef!,
      mapping: {
        rowSelector: '.job',
        company: '小米',
        fields: { title: { selector: '.title' } },
      },
      nextPageSelector: '#next-page',
      maxPages: 5,
    }, { taskId: fakeTaskId, store: fakeStore as any });

    if (extractRes.status === 'FAILED') console.error('extractRes failed with error:', extractRes.error);
    expect(extractRes.status).toBe('SUCCESS');
    if (extractRes.status !== 'SUCCESS') return;

    // 验证自动翻页合并了第 1 页、第 2 页、第 3 页的所有岗位 (共 5 岗)
    expect(extractRes.batch?.count).toBe(5);
    expect(fakeStore.saveJobBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        company: '小米',
        jobs: expect.arrayContaining([
          expect.objectContaining({ title: '岗位1' }),
          expect.objectContaining({ title: '岗位3' }),
          expect.objectContaining({ title: '岗位5' }),
        ]),
      }),
      undefined
    );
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
  const originalEnvKey = process.env.SEARCH_API_KEY;

  beforeEach(() => {
    process.env.SEARCH_API_KEY = 'test-serper-key-12345';
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env.SEARCH_API_KEY = originalEnvKey;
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
    delete process.env.SEARCH_API_KEY;
    const resNoKey = await webSearch({ query: '未配置密钥测试' });
    expect(resNoKey.status).toBe('FAILED');
    if (resNoKey.status === 'FAILED') {
      expect(resNoKey.error).toContain('SEARCH_API_KEY');
    }

    // 场景 B: Serper 返回 401 Unauthorized
    process.env.SEARCH_API_KEY = 'invalid-key';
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

  it('TC-SERPER-09 (领域参数加权与聚合过滤): 支持 siteDomains 域名限定、中介过滤与 portalType 专属大厅加权', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        organic: [
          {
            title: '牛客网 - 小米实习面经',
            link: 'https://www.nowcoder.com/discuss/123',
            snippet: '小米实习笔试面试讨论',
          },
          {
            title: '探索机会 | 小米招聘',
            link: 'https://hr.xiaomi.com/website/opportunities.html?city=深圳&project=实习',
            snippet: '普通招聘展示页',
          },
          {
            title: '小米实习生招聘 - 飞书',
            link: 'https://xiaomi.jobs.f.mioffice.cn/internship/',
            snippet: '小米专有实习招聘大厅，566个在招岗位',
          },
          {
            title: '2026实习大狂欢 - 落地单页',
            link: 'https://hr.xiaomi.com/land.html?pageId=99',
            snippet: '营销落地专题',
          },
        ],
      }),
    });

    const res = await webSearch({
      query: '小米 实习 招聘',
      siteDomains: ['mi.com', 'xiaomi.com', 'mioffice.cn'],
      excludeAggregators: true,
      portalType: 'internship',
    });

    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    // 1. 第三方聚合平台 (nowcoder.com) 必须被自动过滤
    expect(res.results.some((r) => r.url.includes('nowcoder.com'))).toBe(false);

    // 2. 所有保留的结果必须符合 siteDomains 白名单
    expect(res.results.every((r) => r.domainMatch === true)).toBe(true);

    // 3. 专有实习大厅必须被赋予 isJobHub 属性并排在第一位 (击败普通 opportunities 与营销落地页)
    expect(res.results[0].url).toBe('https://xiaomi.jobs.f.mioffice.cn/internship/');
    expect(res.results[0].isJobHub).toBe(true);

    // 4. 营销落地页必须被排在最后
    expect(res.results[res.results.length - 1].url).toContain('land.html');
  });
});
