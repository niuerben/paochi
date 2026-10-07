import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import { ChromeResumeRenderer } from '../../packages/infrastructure/src/browser/resume-renderer.js';
import { ApplicationV2Service } from '../../packages/application/src/services/application-v2.js';
import { SqliteApplicationRepository } from '../../packages/infrastructure/src/sqlite/repositories/application-v2.js';
import { fixture, opportunity, command, source } from '../fixtures/helpers.js';
import { greenhouseFixture } from './https-fixture.js';
import type { BrowserObservation } from '../../packages/application/src/ports/browser.js';
import type { Review, Authorization } from '../../packages/application/src/ports/application-v2.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';

describe.sequential('v2 tools through real Chrome and HTTPS Greenhouse fixture', () => {
  let data: string;
  let context: BrowserContext;
  let web: Awaited<ReturnType<typeof greenhouseFixture>>;
  let browser: PlaywrightBrowser;
  const renderer = new ChromeResumeRenderer();
  const f = fixture();
  const repo = new SqliteApplicationRepository(f.store);
  let app: ApplicationV2Service;
  const signal = () => new AbortController().signal;
  beforeAll(async () => {
    data = await mkdtemp(join(tmpdir(), 'paochi-v2-'));
    web = await greenhouseFixture();
    const launch = chromium.launchPersistentContext.bind(chromium);
    vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (path, options) => {
      context = await launch(path, { ...options, ignoreHTTPSErrors: true });
      return context;
    });
    browser = new PlaywrightBrowser(data, async (file, sig) => app.resolveFile(file, sig));
    app = new ApplicationV2Service(f.service, repo, browser, renderer, ['localhost']);
  });
  afterAll(async () => {
    await browser?.close();
    await renderer.close();
    f.store.close();
    await web?.close();
    vi.restoreAllMocks();
    if (dirname(resolve(data)) !== resolve(tmpdir()) || !basename(data).startsWith('paochi-v2-'))
      throw new Error('Unsafe temporary root');
    await rm(data, { recursive: true, force: true });
  });
  it('executes all six registered tools, verifies PDF bytes, requires UI authorization and submits once', async () => {
    const job = f.store.put('job', { ...f.job, url: web.url });
    const task = f.service.prepare(opportunity({ ...f, job }));
    const queued = f.store.list('workItem').find((w) => w.subject.id === task.id)!;
    let work = f.store.put('workItem', { ...queued, status: 'RUNNING', generation: 1 });
    const tools = new ToolRegistry(f.service, source);
    let calls = 0;
    const run = (name: string, input: unknown) =>
      tools.execute(work, `v2-${++calls}`, name, input, signal());
    await run('open_application_form', { taskId: task.id, jobId: job.id });
    const page = context.pages().find((p) => p.url() === web.url + '/')!;
    await page.frameLocator('iframe').locator('input').waitFor();
    let raw = app.contextData(task.id).observation!;
    await run('read_application_form', { binding: raw.binding });
    raw = app.contextData(task.id).observation!;
    const fields = raw.controls.filter((c) => c.type !== 'FILE');
    expect(fields.every((c) => c.type !== 'UNSUPPORTED')).toBe(true);
    expect(fields.filter((c) => c.label === 'Duplicate')).toHaveLength(2);
    expect(fields.find((c) => c.label === 'Country')?.choices).toEqual(['China', 'Singapore']);
    expect(fields.find((c) => c.label === 'Name')?.required).toBe(true);
    const ctx = () => {
      const a = app.material(task.id)!;
      return {
        taskId: task.id,
        taskVersion: f.service.require('task', task.id).version,
        artifactId: a.id,
        artifactVersion: a.version,
      };
    };
    await run('define_form_fields', {
      ...ctx(),
      formSnapshotId: raw.id,
      fields: fields.map((c) => ({
        id: c.id,
        label: c.label,
        required: c.required,
        category: c.label === 'Country' ? 'PREFERENCE' : 'FACT',
        type: c.type,
        choices: c.choices,
        ...(c.maxLength === undefined ? {} : { maxLength: Math.min(10000, c.maxLength) }),
      })),
    });
    const resume =
      '浏览器验收测试简历，非真实申请\n姓名：测试用户\nTypeScript 与 SQLite 项目经验\n' +
      '中文多页排版验证：长段落和换行必须可读。\n'.repeat(120);
    await run('save_resume_draft', {
      ...ctx(),
      resumeVersion: app.material(task.id)!.resumeVersion,
      resumeText: resume,
      evidenceIds: [f.evidence.id],
      missing: [],
    });
    const answers = app
      .material(task.id)!
      .formFields.map((field) => ({
        fieldId: field.id,
        fieldVersion: field.version,
        answer:
          field.label === 'Email'
            ? 'browser-test@example.invalid'
            : field.label === 'Country'
              ? 'Singapore'
              : field.type === 'URL'
                ? 'https://example.invalid/test'
                : 'Browser Acceptance Test',
        evidenceIds: [f.evidence.id],
      }));
    await run('save_form_answers', { ...ctx(), answers });
    let a = app.material(task.id)!;
    const file = (await app.command(
      'resume.export',
      a.id,
      command({ resumeVersion: a.resumeVersion, format: 'PDF' }, a.version),
      signal(),
    )) as import('../../packages/application/src/ports/browser.js').BrowserFile;
    const pdf = await PDFDocument.load(repo.file(file.fileId)!.bytes);
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    await writeFile(join(data, 'resume.pdf'), repo.file(file.fileId)!.bytes);
    await mkdir('artifacts/application-v2', { recursive: true });
    await writeFile('artifacts/application-v2/resume-preview.pdf', repo.file(file.fileId)!.bytes);
    const text = (await app.command(
      'resume.export',
      a.id,
      command({ resumeVersion: a.resumeVersion, format: 'TXT' }, a.version),
      signal(),
    )) as typeof file;
    expect(new TextDecoder().decode(repo.file(text.fileId)!.bytes)).toBe(resume);
    const attachment = raw.controls.find((c) => c.type === 'FILE')!;
    const material = {
      artifactId: a.id,
      artifactVersion: a.version,
      resumeVersion: a.resumeVersion,
    };
    const filled = (await run('fill_application_form', {
      binding: raw.binding,
      formSnapshotId: raw.id,
      material,
      fields: a.formFields.map((field) => ({
        fieldId: field.id,
        fieldRef: raw.controls.find((c) => c.id === field.id)!.fieldRef,
        fieldVersion: field.version,
        answer: field.answer,
        evidenceIds: field.evidenceIds,
      })),
      attachments: [{ attachmentId: attachment.id, fieldRef: attachment.fieldRef, file }],
    })) as {
      binding: BrowserObservation['binding'];
      formSnapshotId: string;
      fields: Array<{ status: string }>;
      attachments: Array<{ status: string }>;
    };
    expect(filled.fields.every((f) => f.status === 'FILLED')).toBe(true);
    expect(filled.attachments[0].status).toBe('UPLOADED');
    expect(web.submissions()).toBe(0);
    const review = (await run('review_application_form', {
      binding: filled.binding,
      formSnapshotId: filled.formSnapshotId,
      material,
    })) as Review;
    expect(review.status).toBe('READY');
    const card = repo.list('card').at(-1)!;
    f.store.put('workItem', { ...f.service.require('workItem', work.id), status: 'WAITING_INPUT' });
    const auth = app.respond(
      card.id,
      command({ optionId: 'authorize_submission', confirmed: true }, card.version),
    ) as Authorization;
    work = f.store.put('workItem', {
      ...f.service.require('workItem', work.id),
      status: 'RUNNING',
    });
    a = app.material(task.id)!;
    expect(a.version).toBe(material.artifactVersion);
    const input = {
      binding: review.binding,
      formSnapshotId: review.formSnapshotId,
      material,
      operationId: randomUUID(),
      reviewId: review.id,
      authorizationId: auth.id,
    };
    const submitted = (await run('submit_application_form', input)) as {
      status: string;
      reason?: string;
    };
    if (submitted.status === 'UNKNOWN')
      console.log(JSON.stringify({ submitted, submissions: web.submissions() }));
    expect(submitted.status).toBe('SUCCEEDED');
    expect(web.submissions()).toBe(1);
    expect(
      await run('verify_application_submission', {
        binding: input.binding,
        operationId: input.operationId,
      }),
    ).toMatchObject({ status: 'SUCCEEDED' });
    expect(await run('submit_application_form', input)).toMatchObject({ status: 'SUCCEEDED' });
    expect(web.submissions()).toBe(1);
    expect(f.store.list('application')).toHaveLength(1);
  }, 120000);
});
