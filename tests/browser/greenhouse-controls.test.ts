import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { chromium, type BrowserContext } from 'playwright-core';
import { createHash } from 'node:crypto';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import { browserFixture } from './fixture.js';

describe.sequential('Greenhouse control and passive provider frames in real Chrome', () => {
  let web: Awaited<ReturnType<typeof browserFixture>>, data: string, context: BrowserContext;
  let adapter: PlaywrightBrowser;
  const signal = () => new AbortController().signal;
  beforeAll(async () => {
    web = await browserFixture();
    data = await mkdtemp(join(tmpdir(), 'paochi-gh-controls-'));
    const launch = chromium.launchPersistentContext.bind(chromium);
    vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (path, options) => {
      context = await launch(path, { ...options, ignoreHTTPSErrors: true });
      return context;
    });
    adapter = new PlaywrightBrowser(data, async file => ({ file, bytes: Buffer.from('Resume') }));
  });
  afterAll(async () => {
    await adapter?.close();
    await web?.close();
    vi.restoreAllMocks();
    if (dirname(resolve(data)) !== resolve(tmpdir()) || !basename(data).startsWith('paochi-gh-controls-')) throw new Error('Unsafe temp root');
    await rm(data, { recursive: true, force: true });
  });
  const open = () => adapter.open({ taskId: crypto.randomUUID(), jobId: crypto.randomUUID(),
    pageUrl: web.url + '/greenhouse-controls', allowedHosts: ['localhost'] }, signal());
  it('reads real bytes after the native upload input disappears and invalidates removed or replaced files', async () => {
    const o = await adapter.open({ taskId: crypto.randomUUID(), jobId: crypto.randomUUID(),
      pageUrl: web.url + '/greenhouse-upload', allowedHosts: ['localhost'] }, signal());
    const control = o.controls[0];
    const file = { fileId: crypto.randomUUID(), artifactId: crypto.randomUUID(), artifactVersion: 1,
      resumeVersion: 1, format: 'TXT' as const, mimeType: 'text/plain' as const, fileName: 'resume.txt', byteLength: 6, status: 'DRAFT' as const };
    const result = await adapter.upload({ binding: o.binding, formSnapshotId: o.id,
      attachments: [{ fieldRef: control.fieldRef, expectedFiles: [], file }] }, signal());
    expect(result.results[0]).toMatchObject({ status: 'UPLOADED', observedFile: {
      name: 'resume.txt', byteLength: 6, sha256: createHash('sha256').update('Resume').digest('hex') } });
    expect(result.observation.id).toBe(o.id);
    expect(result.observation.controls[0].fieldRef).toBe(control.fieldRef);
    const page = context.pages().find(p => p.url().endsWith('/greenhouse-upload'))!;
    expect(await page.locator('input[type=file]').count()).toBe(0);
    const reread = await adapter.observe(result.observation.binding, signal());
    expect(reread.controls[0].files).toEqual(result.observation.controls[0].files);
    await page.locator('.file-upload__filename p').evaluate(e => e.textContent = 'different.txt');
    expect((await adapter.observe(reread.binding, signal())).controls[0].files).toEqual([]);
    await page.getByRole('button', { name: 'Remove file' }).click();
    const empty = await adapter.observe(reread.binding, signal());
    expect(empty.controls[0].files).toEqual([]);
    expect(empty.controls[0].fieldRef).toBe(control.fieldRef);
    await page.locator('input').setInputFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: Buffer.from('Alter!') });
    await page.locator('.file-upload__filename p').waitFor();
    const replacement = await adapter.observe(empty.binding, signal());
    expect(replacement.controls[0].files[0].sha256).toBe(createHash('sha256').update('Alter!').digest('hex'));
    await expect(adapter.upload({ binding: reread.binding, formSnapshotId: reread.id,
      attachments: [{ fieldRef: control.fieldRef, expectedFiles: reread.controls[0].files, file }] }, signal()))
      .rejects.toMatchObject({ code: 'FORM_REFERENCE_STALE' });
  }, 45000);
  it('reads the uniquely selected country label instead of guessing from a shared dialing code', async () => {
    const o = await adapter.open({ taskId: crypto.randomUUID(), jobId: crypto.randomUUID(),
      pageUrl: web.url + '/country-display', allowedHosts: ['localhost'] }, signal());
    expect(o.controls[0].value).toBe('United States +1');
    const filled = await adapter.fill({ binding: o.binding, formSnapshotId: o.id,
      fields: [{ fieldRef: o.controls[0].fieldRef, expectedValue: 'United States +1', answer: 'Canada +1' }] }, signal());
    expect(filled.results[0]).toMatchObject({ status: 'FILLED', readback: 'Canada +1' });
  }, 45000);
  it('waits for asynchronously loaded school options rather than classifying a pending menu as unsupported', async () => {
    const o = await adapter.open({ taskId: crypto.randomUUID(), jobId: crypto.randomUUID(),
      pageUrl: web.url + '/async-greenhouse', allowedHosts: ['localhost'] }, signal());
    expect(o.controls[0]).toMatchObject({ type: 'CHOICE', choices: ['Test school'] });
    const filled = await adapter.fill({ binding: o.binding, formSnapshotId: o.id,
      fields: [{ fieldRef: o.controls[0].fieldRef, expectedValue: '', answer: 'Test school' }] }, signal());
    expect(filled.results[0]).toMatchObject({ status: 'FILLED', readback: 'Test school' });
  }, 45000);
  it('reopens a menu once after its first open produced no options, reading fresh options', async () => {
    const o = await adapter.open({ taskId: crypto.randomUUID(), jobId: crypto.randomUUID(),
      pageUrl: web.url + '/retry-greenhouse', allowedHosts: ['localhost'] }, signal());
    expect(o.controls[0]).toMatchObject({ type: 'CHOICE', choices: ['Test school'] });
  }, 45000);
  it('reads all countries, fills numeric values, and rejects changed numeric constraints', async () => {
    let o = await open();
    const country = o.controls.find(c => c.label === 'Country')!;
    const year = o.controls.find(c => c.label === 'Year')!;
    expect(country.type).toBe('CHOICE');
    expect(country.choices).toHaveLength(244);
    expect(year.numeric).toEqual({ min: 2000, max: 2030, step: 1 });
    const filled = await adapter.fill({ binding: o.binding, formSnapshotId: o.id,
      fields: [{ fieldRef: year.fieldRef, expectedValue: '', answer: '2026' }] }, signal());
    expect(filled.results[0]).toMatchObject({ status: 'FILLED', readback: '2026' });
    o = filled.observation;
    const bad = await adapter.fill({ binding: o.binding, formSnapshotId: o.id,
      fields: [{ fieldRef: year.fieldRef, expectedValue: '2026', answer: '2026.5' }] }, signal());
    expect(bad.results[0]).toMatchObject({ status: 'FAILED', code: 'FORM_VALIDATION_FAILED' });
    const page = context.pages().find(p => p.url().endsWith('/greenhouse-controls'))!;
    await page.locator('input').evaluate(e => e.setAttribute('max', '2025'));
    await expect(adapter.fill({ binding: o.binding, formSnapshotId: o.id,
      fields: [{ fieldRef: year.fieldRef, expectedValue: '2026', answer: '2024' }] }, signal())).rejects.toMatchObject({ code: 'FORM_REFERENCE_STALE' });
  }, 45000);
  it('excludes provider controls, permits an invisible badge, and requires takeover for a visible challenge', async () => {
    const o = await open();
    const page = context.pages().at(-1)!;
    await page.route('https://www.recaptcha.net/recaptcha/**', route => route.fulfill({
      contentType: 'text/html', body: '<input aria-label="Provider control">',
    }));
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = 'https://www.recaptcha.net/recaptcha/enterprise/anchor?size=invisible';
      frame.style.cssText = 'width:256px;height:60px';
      document.body.append(frame);
    });
    await page.frameLocator('iframe').locator('input').waitFor();
    const passive = await adapter.observe(o.binding, signal());
    expect(passive.access).toBe('AVAILABLE');
    expect(passive.controls.some(c => c.label === 'Provider control')).toBe(false);
    await page.locator('iframe').evaluate(e => (e as HTMLIFrameElement).src = 'https://www.recaptcha.net/recaptcha/enterprise/bframe');
    await page.frameLocator('iframe').locator('input').waitFor();
    expect((await adapter.observe(o.binding, signal())).access).toBe('CAPTCHA_REQUIRED');
  }, 45000);
});
