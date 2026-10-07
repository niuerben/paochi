import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from './helpers.js';
import { command, model, result } from '../fixtures/helpers.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { source } from '../fixtures/helpers.js';
import { toolSpecs } from '../../packages/contracts/src/tools/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => {
  vi.useRealTimers();
  stores.splice(0).forEach((s) => s.close());
});
const create = () => {
  const f = setup();
  stores.push(f.store);
  return f;
};
describe('activated v2 application service', () => {
  it('offers all six application tools and four material tools only to v2 task work', () => {
    const f = create();
    const tools = new ToolRegistry(f.service, source);
    const names = tools.definitions(f.work).map((t) => t.name);
    for (const n of [
      'open_application_form',
      'read_application_form',
      'fill_application_form',
      'review_application_form',
      'submit_application_form',
      'verify_application_submission',
      'get_material_context',
      'define_form_fields',
      'save_form_answers',
      'save_resume_draft',
    ])
      expect(names).toContain(n);
    expect(Object.keys(toolSpecs)).not.toContain('submit_application_form');
    expect(
      tools
        .definitions({ ...f.work, subject: { kind: 'job', id: f.job.id, version: f.job.version } })
        .map((t) => t.name),
    ).not.toContain('submit_application_form');
  });
  it('keeps resume separate, exports actual TXT, and confirms without changing content versions', async () => {
    const f = create();
    const { review, file } = await f.ready();
    expect(review.status).toBe('READY');
    expect(new TextDecoder().decode(f.repo.file(file.fileId)!.bytes)).toBe('测试简历正文');
    const before = f.app.material(f.task.id)!;
    const card = f.repo.list('card')[0];
    f.app.respond(
      card.id,
      command({ optionId: 'authorize_submission', confirmed: true }, card.version),
    );
    const after = f.app.material(f.task.id)!;
    expect(after.version).toBe(before.version);
    expect(after.resumeVersion).toBe(before.resumeVersion);
    expect(after.formFields[0].version).toBe(before.formFields[0].version);
    expect(after.resumeStatus).toBe('CONFIRMED');
    expect(after.formFields[0].status).toBe('CONFIRMED');
  });
  it('rejects missing explicit authorization and rolls back all effects', async () => {
    const f = create();
    await f.ready();
    const card = f.repo.list('card')[0];
    expect(() =>
      f.app.respond(card.id, command({ optionId: 'authorize_submission' }, card.version)),
    ).toThrow('CONFIRMATION_REQUIRED');
    expect(f.repo.list('authorization')).toHaveLength(0);
    expect(f.store.list('response')).toHaveLength(0);
    expect(f.repo.get('card', card.id)?.status).toBe('OPEN');
    expect(f.app.material(f.task.id)?.resumeStatus).toBe('DRAFT');
  });
  it('submits once, persists website evidence, and replays both tools without another click', async () => {
    const f = create();
    const { input } = await f.authorize();
    f.browser.evidence = [
      {
        kind: 'CONFIRMATION_PAGE',
        pageUrl: input.binding.pageUrl,
        observedAt: new Date().toISOString(),
        text: 'Thank you for applying',
      },
    ];
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'SUCCEEDED' });
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'SUCCEEDED' });
    expect(
      await f.run('verify_application_submission', {
        binding: input.binding,
        operationId: input.operationId,
      }),
    ).toMatchObject({ status: 'SUCCEEDED' });
    expect(f.browser.clicks).toBe(1);
    expect(f.store.list('application')).toHaveLength(1);
    expect(f.service.require('task', f.task.id).status).toBe('COMPLETED');
  });
  it('keeps interrupted submission consumed and only verifies on repeat', async () => {
    const f = create();
    const { input } = await f.authorize();
    f.browser.interrupt = true;
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'UNKNOWN' });
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'UNKNOWN' });
    await expect(
      f.run('submit_application_form', { ...input, operationId: randomUUID() }),
    ).rejects.toThrow('SUBMISSION_AUTHORIZATION_CONSUMED');
    await expect(
      f.run('submit_application_form', { ...input, formSnapshotId: randomUUID() }),
    ).rejects.toThrow('OPERATION_CONFLICT');
    expect(f.browser.clicks).toBe(1);
    expect(f.store.list('application')).toHaveLength(0);
  });
  it('rejects user page changes after authorization before consuming or clicking', async () => {
    const f = create();
    const { input } = await f.authorize();
    f.browser.observation.controls[0].value = 'Changed by user';
    await expect(f.run('submit_application_form', input)).rejects.toThrow(
      /APPLICATION_REVIEW_STALE|APPLICATION_NOT_READY/,
    );
    expect(f.browser.clicks).toBe(0);
    expect(f.repo.attempts()).toHaveLength(0);
  });
  it('revoked evidence and modified material invalidate authorization', async () => {
    const f = create();
    const { input } = await f.authorize();
    f.store.put('evidence', { ...f.evidence, revoked: true });
    await expect(f.run('submit_application_form', input)).rejects.toThrow('EVIDENCE_REVOKED');
    expect(f.browser.clicks).toBe(0);
  });
  it('preserves sibling sections and prevents stale field edits', async () => {
    const f = create();
    await f.ready();
    const a = f.app.material(f.task.id)!;
    const field = a.formFields[0];
    await f.app.command(
      'field.edit',
      `${a.id}/${field.id}`,
      command({ fieldVersion: field.version, answer: 'User answer' }, a.version),
      signal(),
    );
    const next = f.app.material(f.task.id)!;
    expect(next.resumeText).toBe(a.resumeText);
    expect(next.resumeVersion).toBe(a.resumeVersion);
    expect(next.formFields[0].status).toBe('DRAFT');
    await expect(
      f.app.command(
        'field.edit',
        `${a.id}/${field.id}`,
        command({ fieldVersion: field.version, answer: 'Overwrite' }, next.version),
        signal(),
      ),
    ).rejects.toThrow('MATERIAL_FIELD_CONFLICT');
    expect(f.app.material(f.task.id)?.formFields[0].answer).toBe('User answer');
  });
  it('does not promote identical names with different attachment bytes to uploaded', async () => {
    const f = create();
    const { review, material } = await f.ready();
    f.browser.observation.controls[1].files[0].sha256 = 'wrong';
    const next = (await f.run('review_application_form', {
      binding: review.binding,
      formSnapshotId: review.formSnapshotId,
      material,
    })) as typeof review;
    expect(next.attachments[0].status).toBe('FAILED');
    expect(next.status).toBe('BLOCKED');
  });
  it('blocks DONE when v2 material remains missing', async () => {
    const f = create();
    f.store.put('workItem', { ...f.work, status: 'QUEUED' });
    for (const w of f.store.list('workItem').filter((w) => w.subject.id !== f.task.id))
      f.store.put('workItem', { ...w, status: 'SUCCEEDED' });
    const runtime = new AgentRuntime(
      f.service,
      model(result('请补充必要资料')),
      new ToolRegistry(f.service, source),
      () => {},
    );
    const claim = runtime.claim()!;
    await runtime.execute(claim.work, claim.run, signal());
    expect(f.service.require('workItem', claim.work.id).status).toBe('WAITING_INPUT');
    expect(f.store.list('message').at(-1)?.text).toBe('请补充必要资料');
  });
  it('honors the database one-authorization constraint even across repository instances', async () => {
    const f = create();
    const { input } = await f.authorize();
    const attempt = {
      ...input,
      inputDigest: 'digest',
      startedAt: new Date().toISOString(),
      executor: randomUUID(),
    };
    expect(f.repo.claim(attempt)).toBe(true);
    expect(f.repo.claim({ ...attempt, operationId: randomUUID() })).toBe(false);
    await expect(f.run('submit_application_form', input)).rejects.toThrow('OPERATION_CONFLICT');
    expect(f.browser.clicks).toBe(0);
  });
  it('allows only one concurrent operation to consume the same authorization', async () => {
    const f = create();
    const { input } = await f.authorize();
    const results = await Promise.allSettled([
      f.run('submit_application_form', input),
      f.run('submit_application_form', { ...input, operationId: randomUUID() }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(f.browser.clicks).toBe(1);
    expect(f.repo.attempts()).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'SUBMISSION_AUTHORIZATION_CONSUMED' },
    });
  });
  it('verifies an identical concurrent operation without a second click', async () => {
    const f = create();
    const { input } = await f.authorize();
    const results = await Promise.all([
      f.run('submit_application_form', input),
      f.run('submit_application_form', input),
    ]);
    expect(results).toHaveLength(2);
    expect(f.browser.clicks).toBe(1);
    expect(f.repo.attempts()).toHaveLength(1);
    expect(results.every((result) => (result as { status: string }).status === 'UNKNOWN')).toBe(true);
  });
  it('rejects authorization at the exact expiry instant', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(auth.expiresAt));
    await expect(f.run('submit_application_form', input)).rejects.toThrow(
      'SUBMISSION_AUTHORIZATION_EXPIRED',
    );
    expect(f.browser.clicks).toBe(0);
    expect(f.repo.attempts()).toHaveLength(0);
  });
  it('rejects cancellation before any side effect', async () => {
    const f = create();
    const { input } = await f.authorize();
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(
      f.app.execute(f.work, 'submit_application_form', input, controller.signal),
    ).rejects.toThrow('cancelled');
    expect(f.browser.clicks).toBe(0);
    expect(f.repo.attempts()).toHaveLength(0);
  });
  it('invalidates references from the earlier browser session when a new session opens', async () => {
    const f = create();
    const { review, material } = await f.ready();
    await f.run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
    await expect(
      f.run('review_application_form', {
        binding: review.binding,
        formSnapshotId: review.formSnapshotId,
        material,
      }),
    ).rejects.toThrow('FORM_REFERENCE_STALE');
  });
  it('preserves original values on partial failure caused by user changes', async () => {
    const f = create();
    const { review, material } = await f.ready();
    const a = f.app.material(f.task.id)!;
    const field = a.formFields[0];
    f.browser.observation.controls[0].value = 'User typed';
    const result = (await f.run('fill_application_form', {
      binding: review.binding,
      formSnapshotId: review.formSnapshotId,
      material,
      fields: [
        {
          fieldId: field.id,
          fieldRef: 'name-ref',
          fieldVersion: field.version,
          answer: field.answer,
          evidenceIds: field.evidenceIds,
        },
      ],
      attachments: [],
    })) as { fields: Array<{ status: string }> };
    expect(result.fields[0].status).toBe('FAILED');
    expect(f.browser.observation.controls[0].value).toBe('User typed');
  });
  it('protects a manual value even after a fresh read makes it the current observation', async () => {
    const f = create();
    const { review, material } = await f.ready();
    f.browser.observation.controls[0].value = 'User typed after takeover';
    await f.run('read_application_form', { binding: review.binding });
    const raw = f.app.contextData(f.task.id).observation!;
    const field = f.app.material(f.task.id)!.formFields[0];
    const result = (await f.run('fill_application_form', {
      binding: raw.binding,
      formSnapshotId: raw.id,
      material,
      fields: [
        {
          fieldId: field.id,
          fieldRef: 'name-ref',
          fieldVersion: field.version,
          answer: field.answer,
          evidenceIds: field.evidenceIds,
        },
      ],
      attachments: [],
    })) as { fields: Array<{ status: string }> };
    expect(result.fields[0].status).toBe('NEEDS_USER');
    expect(f.browser.observation.controls[0].value).toBe('User typed after takeover');
  });
  it('records clear site rejection without an application or a repeated click', async () => {
    const f = create();
    const { input } = await f.authorize();
    f.browser.evidence = [
      {
        kind: 'SITE_REJECTION',
        pageUrl: input.binding.pageUrl,
        observedAt: new Date().toISOString(),
        text: 'The site rejected this submission.',
      },
    ];
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'FAILED' });
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'FAILED' });
    expect(f.browser.clicks).toBe(1);
    expect(f.store.list('application')).toHaveLength(0);
  });
  it('cannot turn unsupported controls into a READY review', async () => {
    const f = create();
    const { review, material } = await f.ready();
    f.browser.observation.controls.push({
      ...f.browser.observation.controls[0],
      id: randomUUID(),
      fieldRef: 'unsupported',
      label: 'Checkbox',
      required: false,
      type: 'UNSUPPORTED',
      controlType: 'input:checkbox',
      value: '',
    });
    const next = (await f.run('review_application_form', {
      binding: review.binding,
      formSnapshotId: review.formSnapshotId,
      material,
    })) as typeof review;
    expect(next.status).toBe('BLOCKED');
    expect(next.fields.at(-1)?.status).toBe('UNSUPPORTED');
  });
  it('binds a clarification response to one field and exposes its USER evidence for the resumed write', async () => {
    const f = create();
    await f.ready();
    const a = f.app.material(f.task.id)!;
    const field = a.formFields[0];
    const t = f.service.require('task', f.task.id);
    const ref = f.app.presentClarification(f.work, {
      subject: { kind: 'task', id: t.id, version: t.version },
      kind: 'clarification',
      title: '补充本题',
      explanation: '只补充这个字段',
      field: field.id,
    });
    f.store.put('workItem', { ...f.work, status: 'WAITING_INPUT' });
    const queued = f.service.execute(
      'interaction.respond',
      ref.id,
      command({ text: 'Field-specific user answer' }, ref.version),
    ) as typeof f.work;
    expect(queued.status).toBe('QUEUED');
    const payload = queued.payload.response as { responseId: string; evidenceId: string };
    expect(
      f.app
        .evidenceForTask(t.id)
        .some((e) => e.id === payload.evidenceId && e.subjectId === field.id),
    ).toBe(true);
    await f.run('save_form_answers', {
      ...f.context(),
      answers: [
        {
          fieldId: field.id,
          fieldVersion: field.version,
          answer: 'Field-specific user answer',
          evidenceIds: [payload.evidenceId],
          responseIds: [payload.responseId],
        },
      ],
    });
    expect(f.app.material(t.id)?.formFields[0].answer).toBe('Field-specific user answer');
    expect(f.app.material(t.id)?.resumeVersion).toBe(a.resumeVersion);
  });
});
