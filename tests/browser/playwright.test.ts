import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import type {
  BrowserFile,
  BrowserObservation,
} from '../../packages/application/src/ports/browser.js';
import { browserFixture } from './fixture.js';

const signal = () => new AbortController().signal;
const file = (text = 'Resume'): BrowserFile => ({
  fileId: randomUUID(),
  artifactId: randomUUID(),
  artifactVersion: 1,
  resumeVersion: 1,
  format: 'TXT',
  mimeType: 'text/plain',
  fileName: 'resume.txt',
  byteLength: Buffer.byteLength(text),
  status: 'DRAFT',
});
const write = (observation: BrowserObservation) => ({
  binding: observation.binding,
  formSnapshotId: observation.id,
});
describe.sequential('real Chrome browser adapter', () => {
  let fixture: Awaited<ReturnType<typeof browserFixture>>;
  let data: string;
  let adapter: PlaywrightBrowser;
  let context: BrowserContext;
  const launch = chromium.launchPersistentContext.bind(chromium);
  let bytes = Buffer.from('Resume');
  const adapters: PlaywrightBrowser[] = [];
  beforeAll(async () => {
    data = await mkdtemp(join(tmpdir(), 'paochi-browser-'));
    fixture = await browserFixture();
    // Trust bypass is limited to this self-signed HTTPS fixture, not production launch options.
    vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (path, options) => {
      context = await launch(path, { ...options, ignoreHTTPSErrors: true });
      return context;
    });
    adapter = new PlaywrightBrowser(data, async (metadata) => ({
      file: Object.fromEntries(Object.entries(metadata).reverse()) as BrowserFile,
      bytes,
    }));
    adapters.push(adapter);
  }, 45000);
  afterAll(async () => {
    for (const instance of adapters) await instance.close();
    vi.restoreAllMocks();
    await fixture.close();
    // The absolute directory was created by mkdtemp under OS temp; never touch project data.
    if (
      dirname(resolve(data)) !== resolve(tmpdir()) ||
      !basename(data).startsWith('paochi-browser-')
    )
      throw new Error('Refusing to remove a directory outside the browser test temp root');
    await rm(data, { recursive: true, force: true });
  });
  async function open(path = '/') {
    const observation = await adapter.open(
      {
        taskId: randomUUID(),
        jobId: randomUUID(),
        pageUrl: fixture.url + path,
        allowedHosts: ['localhost'],
      },
      signal(),
    );
    const page = context
      .pages()
      .filter((p) => p.url() === observation.binding.pageUrl)
      .at(-1)!;
    await page.frameLocator('iframe').locator('input').waitFor();
    return { observation: await adapter.observe(observation.binding, signal()), page };
  }
  const field = (o: BrowserObservation, label: string) =>
    o.controls.find((c) => c.label === label)!;
  async function change(
    observation: BrowserObservation,
    page: Page,
    selector: string,
    value: string,
  ) {
    await page.locator(selector).fill(value);
    return adapter.observe(observation.binding, signal());
  }
  it('launches lazily with a dedicated persistent profile, sandbox and visible Chrome', async () => {
    expect(chromium.launchPersistentContext).not.toHaveBeenCalled();
    const { observation } = await open();
    expect(chromium.launchPersistentContext).toHaveBeenCalledWith(
      join(data, 'browser', 'chrome'),
      expect.objectContaining({
        channel: 'chrome',
        headless: false,
        chromiumSandbox: true,
        timeout: 30000,
      }),
    );
    expect(observation.access).toBe('AVAILABLE');
    expect(observation.controls.some((c) => c.label === 'Frame answer')).toBe(true);
    expect(observation.controls.some((c) => c.label === 'token')).toBe(false);
    expect(field(observation, 'Agreement').type).toBe('UNSUPPORTED');
    expect(field(observation, 'Multiple').type).toBe('UNSUPPORTED');
    expect(field(observation, 'Custom').type).toBe('UNSUPPORTED');
    const duplicates = observation.controls.filter((c) => c.label === 'Duplicate');
    expect(new Set(duplicates.map((c) => c.fieldRef)).size).toBe(2);
  }, 45000);
  it('keeps mapping and revision stable across reads and unrelated animation', async () => {
    const { observation } = await open();
    const next = await adapter.observe(observation.binding, signal());
    expect(next.id).toBe(observation.id);
    expect(next.binding.pageRevision).toBe(observation.binding.pageRevision);
    expect(next.observationId).not.toBe(observation.observationId);
  });
  it('fills text, URL, select, radio and iframe and preserves raw whitespace', async () => {
    const { observation } = await open();
    const answers = [
      ['Name', ' Alice '],
      ['Website', 'https://example.com/'],
      ['Story', ' line 1\nline 2 '],
      ['Country', 'Singapore'],
      ['Onsite', 'Remote'],
      ['Frame answer', 'frame text'],
    ];
    const result = await adapter.fill(
      {
        ...write(observation),
        fields: answers.map(([label, answer]) => ({
          fieldRef: field(observation, label).fieldRef,
          expectedValue: field(observation, label).value,
          answer,
        })),
      },
      signal(),
    );
    expect(result.results.map((r) => r.status)).toEqual(answers.map(() => 'FILLED'));
    expect(field(result.observation, 'Name').value).toBe(' Alice ');
    expect(field(result.observation, 'Country').value).toBe('Singapore');
    expect(result.observation.binding.pageRevision).not.toBe(observation.binding.pageRevision);
    expect(result.observation.id).toBe(observation.id);
  });
  it('returns partial failure and actual site rewritten values without claiming a match', async () => {
    const { observation, page } = await open();
    await page.locator('[name=name]').evaluate((e) =>
      e.addEventListener('input', () => {
        (e as HTMLInputElement).value = (e as HTMLInputElement).value.toUpperCase();
      }),
    );
    const result = await adapter.fill(
      {
        ...write(observation),
        fields: [
          { fieldRef: field(observation, 'Name').fieldRef, expectedValue: '', answer: 'Alice' },
          {
            fieldRef: field(observation, 'Agreement').fieldRef,
            expectedValue: 'on',
            answer: 'yes',
          },
          {
            fieldRef: field(observation, 'Read only').fieldRef,
            expectedValue: 'fixed',
            answer: 'changed',
          },
        ],
      },
      signal(),
    );
    expect(result.results[0]).toMatchObject({ status: 'FILLED', readback: 'ALICE' });
    expect(result.results[1]).toMatchObject({
      status: 'NEEDS_USER',
      code: 'FORM_FIELD_UNSUPPORTED',
    });
    expect(result.results[2]).toMatchObject({
      status: 'NEEDS_USER',
      code: 'BROWSER_TAKEOVER_REQUIRED',
    });
  });
  it('rejects stale observations, expected values and replaced elements', async () => {
    const { observation, page } = await open();
    const next = await change(observation, page, '[name=name]', 'User edit');
    const input = {
      ...write(observation),
      fields: [
        { fieldRef: field(observation, 'Name').fieldRef, expectedValue: '', answer: 'overwrite' },
      ],
    };
    await expect(adapter.fill(input, signal())).rejects.toMatchObject({
      code: 'FORM_REFERENCE_STALE',
    });
    const result = await adapter.fill({ ...input, ...write(next) }, signal());
    expect(result.results[0]).toMatchObject({ code: 'FORM_REFERENCE_STALE' });
    expect(await page.locator('[name=name]').inputValue()).toBe('User edit');
    await page.locator('[name=name]').evaluate((e) => e.replaceWith(e.cloneNode(true)));
    const replaced = await adapter.observe(next.binding, signal());
    expect(replaced.id).not.toBe(next.id);
    expect(field(replaced, 'Name').fieldRef).not.toBe(field(next, 'Name').fieldRef);
    const staleRef = await adapter.fill({ ...write(replaced), fields: input.fields }, signal());
    expect(staleRef.results[0]).toMatchObject({ code: 'FORM_REFERENCE_STALE' });
  });
  it('changes mapping/revision for constraints and validates unsupported choices/lengths', async () => {
    const { observation, page } = await open();
    await page.locator('[name=name]').evaluate((e) => e.setAttribute('maxlength', '2'));
    const next = await adapter.observe(observation.binding, signal());
    expect(next.id).not.toBe(observation.id);
    expect(next.binding.pageRevision).not.toBe(observation.binding.pageRevision);
    const result = await adapter.fill(
      {
        ...write(next),
        fields: [
          { fieldRef: field(next, 'Name').fieldRef, expectedValue: '', answer: 'long' },
          {
            fieldRef: field(next, 'Country').fieldRef,
            expectedValue: 'China',
            answer: 'Not an option',
          },
        ],
      },
      signal(),
    );
    expect(
      result.results.every((r) => r.status === 'FAILED' && r.code === 'FORM_VALIDATION_FAILED'),
    ).toBe(true);
  });
  it('observes submission relevant patterns, underlying option values and website validation', async () => {
    const { observation, page } = await open();
    await page.locator('[name=name]').evaluate((e) => {
      e.setAttribute('pattern', '[A-Z]+');
      e.setAttribute('minlength', '2');
    });
    const constrained = await adapter.observe(observation.binding, signal());
    expect(field(constrained, 'Name')).toMatchObject({ pattern: '[A-Z]+', minLength: 2 });
    expect(constrained.id).not.toBe(observation.id);
    await page
      .locator('[name=country] option')
      .first()
      .evaluate((e) => e.setAttribute('value', 'changed-value'));
    const optionChanged = await adapter.observe(constrained.binding, signal());
    expect(field(optionChanged, 'Country').value).toBe('China');
    expect(field(optionChanged, 'Country').choiceValues[0]).toBe('changed-value');
    expect(optionChanged.binding.pageRevision).not.toBe(constrained.binding.pageRevision);
    await page.evaluate(() => {
      const error = document.createElement('div');
      error.setAttribute('role', 'alert');
      error.textContent = 'Please correct your answer';
      document.body.append(error);
    });
    const withError = await adapter.observe(optionChanged.binding, signal());
    expect(withError.issues).toContain('Please correct your answer');
    expect(withError.access).toBe('AVAILABLE');
    expect(withError.binding.pageRevision).not.toBe(optionChanged.binding.pageRevision);
  });
  it('uploads actual bytes, verifies digest and rejects type, size and stale files', async () => {
    const { observation, page } = await open();
    const ref = field(observation, 'Resume').fieldRef;
    const good = file();
    const result = await adapter.upload(
      { ...write(observation), attachments: [{ fieldRef: ref, expectedFiles: [], file: good }] },
      signal(),
    );
    expect(result.results[0]).toMatchObject({
      status: 'UPLOADED',
      file: good,
      observedFile: { byteLength: 6, mimeType: 'text/plain', name: 'resume.txt' },
    });
    expect(result.observation.binding.pageRevision).not.toBe(observation.binding.pageRevision);
    expect(result.observation.id).toBe(observation.id);
    const stale = await adapter.upload(
      {
        ...write(result.observation),
        attachments: [{ fieldRef: ref, expectedFiles: [], file: good }],
      },
      signal(),
    );
    expect(stale.results[0]).toMatchObject({ code: 'FORM_REFERENCE_STALE' });
    await page
      .locator('[name=resume]')
      .evaluate((e) => e.setAttribute('accept', 'application/pdf'));
    let current = await adapter.observe(result.observation.binding, signal());
    const wrong = await adapter.upload(
      {
        ...write(current),
        attachments: [{ fieldRef: ref, expectedFiles: field(current, 'Resume').files, file: good }],
      },
      signal(),
    );
    expect(wrong.results[0]).toMatchObject({ code: 'ATTACHMENT_UPLOAD_FAILED' });
    await page.locator('[name=resume]').evaluate((e) => e.setAttribute('accept', 'text/plain'));
    current = await adapter.observe(current.binding, signal());
    bytes = Buffer.alloc(1025, 65);
    const big = file('A'.repeat(1025));
    const tooBig = await adapter.upload(
      {
        ...write(current),
        attachments: [{ fieldRef: ref, expectedFiles: field(current, 'Resume').files, file: big }],
      },
      signal(),
    );
    expect(tooBig.results[0]).toMatchObject({ code: 'ATTACHMENT_UPLOAD_FAILED' });
    bytes = Buffer.from('Resume');
    await page.locator('[name=resume]').evaluate((e) =>
      e.addEventListener('change', () => {
        (e as HTMLInputElement).value = '';
      }),
    );
    const cleared = await adapter.upload(
      {
        ...write(current),
        attachments: [{ fieldRef: ref, expectedFiles: field(current, 'Resume').files, file: good }],
      },
      signal(),
    );
    expect(cleared.results[0]).toMatchObject({ code: 'ATTACHMENT_UPLOAD_FAILED' });
  });
  it('reports takeover, blocks writes and rereads after user recovery', async () => {
    const login = await adapter.open(
      {
        taskId: randomUUID(),
        jobId: randomUUID(),
        pageUrl: fixture.url + '/login',
        allowedHosts: ['localhost'],
      },
      signal(),
    );
    expect(login.access).toBe('LOGIN_REQUIRED');
    await expect(adapter.fill({ ...write(login), fields: [] }, signal())).rejects.toMatchObject({
      code: 'BROWSER_TAKEOVER_REQUIRED',
    });
    const loginPage = context.pages().find((p) => p.url().endsWith('/login'))!;
    await loginPage.locator('input[type=password]').fill('test-only-secret');
    const loginRead = await adapter.observe(login.binding, signal());
    expect(loginRead.controls.every((control) => control.value !== 'test-only-secret')).toBe(true);
    await loginPage.goto(fixture.url);
    await loginPage.frameLocator('iframe').locator('input').waitFor();
    const recovered = await adapter.observe(login.binding, signal());
    expect(recovered.access).toBe('AVAILABLE');
    expect(recovered.id).not.toBe(login.id);
    const captcha = await adapter.open(
      {
        taskId: randomUUID(),
        jobId: randomUUID(),
        pageUrl: fixture.url + '/captcha',
        allowedHosts: ['localhost'],
      },
      signal(),
    );
    expect(captcha.access).toBe('CAPTCHA_REQUIRED');
    const empty = await adapter.open(
      {
        taskId: randomUUID(),
        jobId: randomUUID(),
        pageUrl: fixture.url + '/empty',
        allowedHosts: ['localhost'],
      },
      signal(),
    );
    expect(empty.access).toBe('USER_TAKEOVER_REQUIRED');
  });
  it('isolates sessions and rejects closed sessions or mismatched ownership', async () => {
    const a = await open(),
      b = await open();
    await a.page.locator('[name=name]').fill('Only A');
    expect(field(await adapter.observe(b.observation.binding, signal()), 'Name').value).toBe('');
    await expect(
      adapter.observe({ ...a.observation.binding, taskId: randomUUID() }, signal()),
    ).rejects.toMatchObject({ code: 'SUBJECT_MISMATCH' });
    await adapter.closeSession(a.observation.binding.browserSessionId, signal());
    await expect(adapter.observe(a.observation.binding, signal())).rejects.toMatchObject({
      code: 'BROWSER_SESSION_CLOSED',
    });
    await b.page.close();
    await expect(adapter.observe(b.observation.binding, signal())).rejects.toMatchObject({
      code: 'BROWSER_SESSION_CLOSED',
    });
  });
  it('serializes concurrent writes to the same session and refuses replay of the old snapshot', async () => {
    const { observation } = await open();
    const input = {
      ...write(observation),
      fields: [
        { fieldRef: field(observation, 'Name').fieldRef, expectedValue: '', answer: 'First' },
      ],
    };
    const results = await Promise.allSettled([
      adapter.fill(input, signal()),
      adapter.fill(input, signal()),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({
      status: 'rejected',
      reason: { code: 'FORM_REFERENCE_STALE' },
    });
    expect(field(await adapter.observe(observation.binding, signal()), 'Name').value).toBe('First');
  });
  it('preserves partial results and marks the last known observation if the page closes mid-operation', async () => {
    const { observation, page } = await open();
    await page
      .locator('[name=story]')
      .evaluate((e) => e.addEventListener('input', () => console.log('close-test-page')));
    page.on('console', (message) => {
      if (message.text() === 'close-test-page') void page.close();
    });
    const result = await adapter.fill(
      {
        ...write(observation),
        fields: [
          {
            fieldRef: field(observation, 'Name').fieldRef,
            expectedValue: '',
            answer: 'Saved before close',
          },
          {
            fieldRef: field(observation, 'Story').fieldRef,
            expectedValue: '',
            answer: 'Uncertain after close',
          },
        ],
      },
      signal(),
    );
    expect(result.results[0]).toMatchObject({ status: 'FILLED', readback: 'Saved before close' });
    expect(result.results[1].status).toBe('FAILED');
    expect(result.observationState).toBe('LAST_KNOWN');
    expect(result.observation.access).toBe('USER_TAKEOVER_REQUIRED');
  });
  it('blocks a newly introduced iframe outside the allowed domain', async () => {
    const { observation, page } = await open();
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = 'https://127.0.0.1:1/forbidden';
      document.body.append(frame);
    });
    await expect
      .poll(async () => (await adapter.observe(observation.binding, signal())).access)
      .toBe('USER_TAKEOVER_REQUIRED');
    const current = await adapter.observe(observation.binding, signal());
    await expect(adapter.fill({ ...write(current), fields: [] }, signal())).rejects.toMatchObject({
      code: 'BROWSER_TAKEOVER_REQUIRED',
    });
  });
  it('rejects disallowed navigation and cancels an in-flight navigation', async () => {
    const request = {
      taskId: randomUUID(),
      jobId: randomUUID(),
      pageUrl: fixture.url + '/redirect',
      allowedHosts: ['localhost'],
    };
    await expect(adapter.open(request, signal())).rejects.toMatchObject({
      code: 'BROWSER_TARGET_REJECTED',
    });
    await expect(
      adapter.open({ ...request, pageUrl: fixture.url + '/two-hop' }, signal()),
    ).rejects.toMatchObject({ code: 'BROWSER_TARGET_REJECTED' });
    const allowed = await adapter.open(
      { ...request, pageUrl: fixture.url + '/allowed-redirect' },
      signal(),
    );
    expect(allowed.binding.pageUrl).toBe(fixture.url + '/');
    await expect(
      adapter.open({ ...request, pageUrl: 'http://localhost/' }, signal()),
    ).rejects.toMatchObject({ code: 'BROWSER_TARGET_REJECTED' });
    const abort = new AbortController();
    const pending = adapter.open({ ...request, pageUrl: fixture.url + '/slow' }, abort.signal);
    const timer = setTimeout(() => abort.abort(), 200);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    clearTimeout(timer);
  });
  it('retains login cookies across restart but invalidates old session IDs', async () => {
    const { observation } = await open();
    await context.addCookies([
      {
        name: 'login-test',
        value: 'retained',
        url: fixture.url,
        expires: Date.now() / 1000 + 86400,
      },
    ]);
    await adapter.close();
    adapter = new PlaywrightBrowser(data);
    adapters.push(adapter);
    const { observation: next } = await open();
    expect((await context.cookies(fixture.url)).find((c) => c.name === 'login-test')?.value).toBe(
      'retained',
    );
    expect(next.binding.browserSessionId).not.toBe(observation.binding.browserSessionId);
    await expect(adapter.observe(observation.binding, signal())).rejects.toMatchObject({
      code: 'BROWSER_SESSION_CLOSED',
    });
    expect(fixture.submissions()).toBe(0);
  }, 45000);
  it('reports a real navigation timeout without retrying', async () => {
    await expect(
      adapter.open(
        {
          taskId: randomUUID(),
          jobId: randomUUID(),
          pageUrl: fixture.url + '/slow',
          allowedHosts: ['localhost'],
        },
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'BROWSER_NAVIGATION_FAILED' });
  }, 45000);
});
