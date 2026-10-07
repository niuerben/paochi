import { createHash, randomUUID } from 'node:crypto';
import { fixture, opportunity, command } from '../fixtures/helpers.js';
import {
  ApplicationV2Service,
  type ApplicationV2ToolName,
} from '../../packages/application/src/services/application-v2.js';
import { SqliteApplicationRepository } from '../../packages/infrastructure/src/sqlite/repositories/application-v2.js';
import type {
  BrowserPort,
  BrowserObservation,
  BrowserBinding,
  BrowserWriteContext,
  BrowserWriteResult,
} from '../../packages/application/src/ports/browser.js';
import type { SubmissionResult } from '../../packages/application/src/ports/application-v2.js';

export const signal = () => new AbortController().signal;
export class TestBrowser implements BrowserPort {
  observation!: BrowserObservation;
  clicks = 0;
  evidence: SubmissionResult['evidence'] = [];
  interrupt = false;
  resolveBytes: (id: string) => Uint8Array = () => new Uint8Array();
  async open(input: { taskId: string; jobId: string; pageUrl: string }) {
    this.observation = {
      id: randomUUID(),
      observationId: randomUUID(),
      binding: {
        taskId: input.taskId,
        jobId: input.jobId,
        pageUrl: input.pageUrl,
        browserSessionId: randomUUID(),
        pageRevision: 'initial',
      },
      observedAt: new Date().toISOString(),
      access: 'AVAILABLE',
      issues: [],
      controls: [
        {
          id: randomUUID(),
          fieldRef: 'name-ref',
          label: 'Name',
          required: true,
          type: 'TEXT',
          controlType: 'input:text',
          value: '',
          choices: [],
          choiceValues: [],
          choiceDisabled: [],
          accept: [],
          files: [],
          validationMessage: '',
          disabled: false,
          readOnly: false,
        },
        {
          id: randomUUID(),
          fieldRef: 'resume-ref',
          label: 'Resume',
          required: true,
          type: 'FILE',
          controlType: 'input:file',
          value: '',
          choices: [],
          choiceValues: [],
          choiceDisabled: [],
          accept: ['text/plain'],
          files: [],
          validationMessage: '',
          disabled: false,
          readOnly: false,
        },
      ],
    };
    return this.observe(this.observation.binding);
  }
  async observe(_binding: BrowserBinding) {
    this.observation.observationId = randomUUID();
    this.observation.observedAt = new Date().toISOString();
    this.observation.binding.pageRevision = createHash('sha256')
      .update(JSON.stringify(this.observation.controls))
      .digest('hex');
    return structuredClone(this.observation);
  }
  async fill(
    input: BrowserWriteContext & {
      fields: { fieldRef: string; expectedValue: string; answer: string }[];
    },
  ): Promise<BrowserWriteResult> {
    const results: BrowserWriteResult['results'] = [];
    for (const f of input.fields) {
      const c = this.observation.controls.find((c) => c.fieldRef === f.fieldRef)!;
      if (c.value !== f.expectedValue)
        results.push({
          fieldRef: f.fieldRef,
          status: 'FAILED',
          code: 'FORM_REFERENCE_STALE',
          message: 'User changed value',
        });
      else {
        c.value = f.answer;
        results.push({ fieldRef: f.fieldRef, status: 'FILLED', readback: c.value });
      }
    }
    return { observation: await this.observe(input.binding), observationState: 'CURRENT', results };
  }
  async upload(
    input: BrowserWriteContext & {
      attachments: {
        fieldRef: string;
        file: import('../../packages/application/src/ports/browser.js').BrowserFile;
      }[];
    },
  ): Promise<BrowserWriteResult> {
    const results: BrowserWriteResult['results'] = [];
    for (const item of input.attachments) {
      const c = this.observation.controls.find((c) => c.fieldRef === item.fieldRef)!;
      const file = {
        name: item.file.fileName,
        mimeType: item.file.mimeType,
        byteLength: item.file.byteLength,
        sha256: createHash('sha256').update(this.resolveBytes(item.file.fileId)).digest('hex'),
      };
      c.files = [file];
      results.push({
        fieldRef: c.fieldRef,
        status: 'UPLOADED',
        file: item.file,
        observedFile: file,
      });
    }
    return { observation: await this.observe(input.binding), observationState: 'CURRENT', results };
  }
  async prepareSubmission() {
    return randomUUID();
  }
  async submitPrepared(_token: string, _signal: AbortSignal, before: () => void) {
    before();
    this.clicks++;
    if (this.interrupt) throw new Error('Disconnected after click');
  }
  async submissionEvidence() {
    return this.evidence;
  }
  async closeSession() {}
  async close() {}
}
export function setup(expiredAuthorization: 'STRICT' | 'REVALIDATE_UNCHANGED' = 'STRICT') {
  const f = fixture();
  const job = f.store.put('job', { ...f.job, url: 'https://boards.greenhouse.io/test/jobs/123' });
  const repo = new SqliteApplicationRepository(f.store);
  const browser = new TestBrowser();
  browser.resolveBytes = (id) => repo.file(id)!.bytes;
  const app = new ApplicationV2Service(
    f.service,
    repo,
    browser,
    {
      render: async () => {
        throw new Error('Test uses TXT');
      },
      close: async () => {},
    },
    undefined,
    expiredAuthorization,
  );
  const task = f.service.prepare(opportunity({ ...f, job }));
  const w = f.store.list('workItem').find((w) => w.subject.id === task.id)!;
  const work = f.store.put('workItem', { ...w, status: 'RUNNING', generation: 1 });
  const context = () => {
    const a = app.material(task.id)!;
    return {
      taskId: task.id,
      taskVersion: f.service.require('task', task.id).version,
      artifactId: a.id,
      artifactVersion: a.version,
    };
  };
  const run = (name: ApplicationV2ToolName, input: unknown) =>
    app.execute(work, name, input, signal());
  async function ready() {
    await run('open_application_form', { taskId: task.id, jobId: job.id });
    await run('save_resume_draft', {
      ...context(),
      resumeVersion: app.material(task.id)!.resumeVersion,
      resumeText: '测试简历正文',
      evidenceIds: [f.evidence.id],
      missing: [],
    });
    const o = browser.observation;
    await run('define_form_fields', {
      ...context(),
      formSnapshotId: o.id,
      fields: [
        {
          id: o.controls[0].id,
          label: 'Name',
          required: true,
          category: 'FACT',
          type: 'TEXT',
          choices: [],
        },
      ],
    });
    const field = app.material(task.id)!.formFields[0];
    await run('save_form_answers', {
      ...context(),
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
    const file = (await app.command(
      'resume.export',
      a.id,
      command({ format: 'TXT', resumeVersion: a.resumeVersion }, a.version),
      signal(),
    )) as import('../../packages/application/src/ports/browser.js').BrowserFile;
    const fill = (await run('fill_application_form', {
      binding: browser.observation.binding,
      formSnapshotId: o.id,
      material: { artifactId: a.id, artifactVersion: a.version, resumeVersion: a.resumeVersion },
      fields: [
        {
          fieldId: field.id,
          fieldRef: o.controls[0].fieldRef,
          fieldVersion: app.material(task.id)!.formFields[0].version,
          answer: 'Test Applicant',
          evidenceIds: [f.evidence.id],
        },
      ],
      attachments: [{ attachmentId: o.controls[1].id, fieldRef: o.controls[1].fieldRef, file }],
    })) as { binding: BrowserBinding; formSnapshotId: string };
    const material = {
      artifactId: a.id,
      artifactVersion: a.version,
      resumeVersion: a.resumeVersion,
    };
    const review = (await run('review_application_form', {
      ...fill,
      material,
    })) as import('../../packages/application/src/ports/application-v2.js').Review;
    return { review, material, file };
  }
  async function authorize() {
    const prepared = await ready();
    const card = repo.list('card').at(-1)!;
    const auth = app.respond(
      card.id,
      command({ optionId: 'authorize_submission', confirmed: true }, card.version),
    ) as import('../../packages/application/src/ports/application-v2.js').Authorization;
    const input = {
      binding: prepared.review.binding,
      formSnapshotId: prepared.review.formSnapshotId,
      material: prepared.material,
      reviewId: prepared.review.id,
      authorizationId: auth.id,
      operationId: randomUUID(),
    };
    return { ...prepared, auth, input };
  }
  return { ...f, app, repo, browser, task, work, job, context, run, ready, authorize };
}
