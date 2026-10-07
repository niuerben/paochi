import { expect, it, vi } from 'vitest';
import { createServer } from 'node:https';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext } from 'playwright-core';
import { fixture, opportunity, command, source } from '../fixtures/helpers.js';
import { SqliteApplicationRepository } from '../../packages/infrastructure/src/sqlite/repositories/application-v2.js';
import { ApplicationV2Service } from '../../packages/application/src/services/application-v2.js';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import type { Review, Authorization } from '../../packages/application/src/ports/application-v2.js';
import type { BrowserBinding, BrowserFile } from '../../packages/application/src/ports/browser.js';

it.each([false, true])(
  'real Chrome expired authorization, user mutation before click=%s',
  async (changed) => {
    const f = fixture();
    const repo = new SqliteApplicationRepository(f.store);
    const directory = await mkdtemp(join(tmpdir(), 'paochi-renewal-'));
    let posts = 0;
    let context: BrowserContext | undefined;
    let browser: PlaywrightBrowser | undefined;
    const web = createServer(
      {
        key: await readFile('tests/browser/fixtures/localhost-key.pem'),
        cert: await readFile('tests/browser/fixtures/localhost-cert.pem'),
      },
      (request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        if (request.method === 'POST') {
          posts++;
          response.end('<div id="application_confirmation">Thank you for applying</div>');
        } else
          response.end(
            '<form id="application_form" method="post"><label>Name<input name="name" required></label><label>Resume<input type="file" accept="text/plain" required></label><button type="submit">Submit Application</button></form>',
          );
      },
    );
    await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
    const url = `https://localhost:${(web.address() as { port: number }).port}/`;
    const launch = chromium.launchPersistentContext.bind(chromium);
    vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (path, options) => {
      context = await launch(path, { ...options, ignoreHTTPSErrors: true });
      return context;
    });
    try {
      const job = f.store.put('job', { ...f.job, url });
      let app: ApplicationV2Service;
      browser = new PlaywrightBrowser(directory, (file, signal) =>
        Promise.resolve(app.resolveFile(file, signal)),
      );
      app = new ApplicationV2Service(
        f.service,
        repo,
        browser,
        {
          render: async () => {
            throw new Error('No PDF during lightweight validation');
          },
          close: async () => {},
        },
        ['localhost'],
        'REVALIDATE_UNCHANGED',
      );
      const task = f.service.prepare(opportunity({ ...f, job }));
      let work = f.store.put('workItem', {
        ...f.store.list('workItem').find((w) => w.subject.id === task.id)!,
        status: 'RUNNING',
        generation: 1,
      });
      const tools = new ToolRegistry(f.service, source);
      let calls = 0;
      const run = (name: string, input: unknown) =>
        tools.execute(work, `renewal-${++calls}`, name, input, new AbortController().signal);
      const materialContext = () => {
        const a = app.material(task.id)!;
        return {
          taskId: task.id,
          taskVersion: f.service.require('task', task.id).version,
          artifactId: a.id,
          artifactVersion: a.version,
        };
      };
      await run('open_application_form', { taskId: task.id, jobId: job.id });
      const raw = app.contextData(task.id).observation!;
      const name = raw.controls.find((c) => c.type === 'TEXT')!;
      const attachment = raw.controls.find((c) => c.type === 'FILE')!;
      await run('define_form_fields', {
        ...materialContext(),
        formSnapshotId: raw.id,
        fields: [
          {
            id: name.id,
            label: name.label,
            required: true,
            category: 'FACT',
            type: 'TEXT',
            choices: [],
          },
        ],
      });
      await run('save_resume_draft', {
        ...materialContext(),
        resumeVersion: app.material(task.id)!.resumeVersion,
        resumeText: '仅供本地验收的简历正文',
        evidenceIds: [f.evidence.id],
        missing: [],
      });
      const field = app.material(task.id)!.formFields[0];
      await run('save_form_answers', {
        ...materialContext(),
        answers: [
          {
            fieldId: field.id,
            fieldVersion: field.version,
            answer: 'Test Applicant',
            evidenceIds: [f.evidence.id],
          },
        ],
      });
      const a = app.material(task.id)!;
      const material = {
        artifactId: a.id,
        artifactVersion: a.version,
        resumeVersion: a.resumeVersion,
      };
      const file = (await app.command(
        'resume.export',
        a.id,
        command({ format: 'TXT', resumeVersion: a.resumeVersion }, a.version),
        new AbortController().signal,
      )) as BrowserFile;
      const filled = (await run('fill_application_form', {
        binding: raw.binding,
        formSnapshotId: raw.id,
        material,
        fields: [
          {
            fieldId: field.id,
            fieldRef: name.fieldRef,
            fieldVersion: a.formFields[0].version,
            answer: 'Test Applicant',
            evidenceIds: [f.evidence.id],
          },
        ],
        attachments: [{ attachmentId: attachment.id, fieldRef: attachment.fieldRef, file }],
      })) as { binding: BrowserBinding; formSnapshotId: string };
      const review = (await run('review_application_form', { ...filled, material })) as Review;
      expect(review.status).toBe('READY');
      const card = repo.list('card').at(-1)!;
      const auth = app.respond(
        card.id,
        command({ optionId: 'authorize_submission', confirmed: true }, card.version),
      ) as Authorization;
      work = f.store.put('workItem', {
        ...f.service.require('workItem', work.id),
        status: 'RUNNING',
      });
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.parse(auth.expiresAt) + 1);
      if (changed) {
        const submit = browser.submitPrepared.bind(browser);
        vi.spyOn(browser, 'submitPrepared').mockImplementation(async (token, signal, before) => {
          await context!
            .pages()
            .find((p) => p.url() === url)!
            .locator('input[name=name]')
            .fill('User mutation');
          await submit(token, signal, before);
        });
      }
      const input = {
        binding: review.binding,
        formSnapshotId: review.formSnapshotId,
        material,
        operationId: randomUUID(),
        reviewId: review.id,
        authorizationId: auth.id,
      };
      expect(await run('submit_application_form', input)).toMatchObject({
        status: changed ? 'UNKNOWN' : 'SUCCEEDED',
      });
      expect(repo.list('revalidation')).toHaveLength(1);
      expect(repo.get('authorization', auth.id)).toEqual(auth);
      await run('verify_application_submission', {
        binding: review.binding,
        operationId: input.operationId,
      });
      await run('submit_application_form', input);
      expect(posts).toBe(changed ? 0 : 1);
    } finally {
      vi.useRealTimers();
      await browser?.close();
      f.store.close();
      await new Promise<void>((done) => web.close(() => done()));
      vi.restoreAllMocks();
      if (
        dirname(resolve(directory)) !== resolve(tmpdir()) ||
        !basename(directory).startsWith('paochi-renewal-')
      )
        throw new Error('Unsafe temporary root');
      await rm(directory, { recursive: true, force: true });
    }
  },
  120000,
);
