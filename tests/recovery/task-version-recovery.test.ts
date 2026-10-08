import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from '../application-v2/helpers.js';
import { command, result } from '../fixtures/helpers.js';
import { meta } from '../../packages/application/src/services/career.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { buildContext, buildBatchContext } from '../../packages/agent/src/context/index.js';
import type { ModelInput, ModelPort } from '../../packages/application/src/ports/model.js';
import { materialToolSpecs } from '../../packages/contracts/src/tools/materials.js';
import { DomainError } from '../../packages/domain/src/common.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach(s => s.close()));
function fixture() {
  const f = setup(); stores.push(f.store);
  for (const w of f.store.list('workItem').filter(w => w.id !== f.work.id)) f.store.put('workItem', { ...w, status: 'SUCCEEDED' });
  return f;
}
const data = (input: ModelInput) => JSON.parse(input.system.split('当前上下文（数据）：\n')[1]);
const call = (name: string, input: unknown) => result('', { name, input, id: randomUUID() });
function runtime(f: ReturnType<typeof fixture>, complete: ModelPort['complete'], phase?: 'MODEL' | 'WAITING_INPUT',
  emit: ConstructorParameters<typeof AgentRuntime>[3] = () => {}) {
  const run = f.store.put('run', { ...meta(), workItemId: f.work.id, sessionId: f.work.sessionId,
    generation: f.work.generation, status: 'RUNNING', modelCalls: 0, toolCalls: 0 });
  const cp = phase && f.store.put('checkpoint', { ...meta(), workItemId: f.work.id, runId: run.id,
    messages: [{ role: 'user', content: JSON.stringify({ subject: f.work.subject }) }], context: 'old context',
    profileVersion: f.service.profile().version, phase, modelCalls: 0, toolCalls: 0, pendingCalls: [] });
  const work = f.store.put('workItem', { ...f.work, lastRunId: run.id, ...(cp ? { checkpointId: cp.id } : {}) });
  const rt = new AgentRuntime(f.service, { configured: true, complete }, f.tools, emit);
  return { rt, work, run, cp };
}
async function open(f: ReturnType<typeof fixture>) {
  return f.run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
}
const getInput = (f: ReturnType<typeof fixture>) => ({ ...f.context(), phase: 'DEFINE', formSnapshotId: f.browser.observation.id });

it('does not save unchanged preparation but increments versions for real binding changes', () => {
  const f = fixture();
  const queued = f.service.require('task', f.task.id);
  f.service.startPreparation(f.task.id);
  const started = f.service.require('task', f.task.id);
  expect(started).toMatchObject({ status: 'PREPARING', version: queued.version + 1 });
  const eventCount = f.store.events(0, 10000).length;
  f.service.startPreparation(f.task.id);
  expect(f.service.require('task', f.task.id)).toEqual(started);
  expect(f.store.events(0, 10000)).toHaveLength(eventCount);
  f.store.put('profile', { ...f.service.profile(), text: 'changed profile' });
  f.service.startPreparation(f.task.id);
  expect(f.service.require('task', f.task.id)).toMatchObject({ version: started.version + 1, profileVersion: f.service.profile().version });
  f.store.put('job', { ...f.service.require('job', f.job.id), text: 'changed job' });
  f.service.startPreparation(f.task.id);
  expect(f.service.require('task', f.task.id)).toMatchObject({ version: started.version + 2, jobVersion: f.service.require('job', f.job.id).version });
  const review = f.store.put('task', { ...f.service.require('task', f.task.id), status: 'NEEDS_REVIEW' });
  f.service.startPreparation(f.task.id);
  expect(f.service.require('task', f.task.id)).toMatchObject({ status: 'PREPARING', version: review.version + 1 });
});

it('gives a new execution the post-transition version while retaining its historical subject', async () => {
  const f = fixture(), inputs: ModelInput[] = [];
  const r = runtime(f, async input => { inputs.push(input); return result('done'); });
  await r.rt.execute(r.work, r.run, signal());
  const current = f.service.require('task', f.task.id);
  expect(JSON.parse(inputs[0].messages[0].content!).subject.version).toBe(current.version);
  expect(data(inputs[0]).applicationV2.currentReferences).toEqual(f.context());
  expect(data(inputs[0]).applicationV2.currentReferences).not.toHaveProperty('formSnapshotId');
  expect(f.service.require('workItem', r.work.id).subject).toEqual(f.work.subject);
});

it('refreshes WAITING_INPUT references without changing historical messages or subjects', async () => {
  const f = fixture(), inputs: ModelInput[] = [];
  f.service.startPreparation(f.task.id);
  await open(f);
  const r = runtime(f, async input => { inputs.push(input); return result('done'); }, 'WAITING_INPUT');
  await r.rt.execute(r.work, r.run, signal());
  const references = { ...f.context(), formSnapshotId: f.browser.observation.id };
  expect(data(inputs[0]).applicationV2.currentReferences).toEqual(references);
  expect(JSON.parse(inputs[0].messages.at(-1)!.content!)).toMatchObject({ currentReferences: references });
  expect(inputs[0].messages[0]).toEqual(r.cp!.messages[0]);
  expect(f.service.require('workItem', r.work.id).subject).toEqual(f.work.subject);
});

it('keeps current references in the compact batch context and uses observation.id', async () => {
  const f = fixture(); await open(f);
  await f.run('get_form_field_batch', getInput(f));
  const compact = buildBatchContext(f.service, f.work);
  expect(compact.currentReferences).toEqual({ ...f.context(), formSnapshotId: f.browser.observation.id });
  expect(compact.currentReferences.formSnapshotId).not.toBe(f.browser.observation.observationId);
  expect(JSON.parse(buildContext(f.service, f.work).system.split('当前上下文（数据）：\n')[1]).applicationV2.currentReferences).toEqual(compact.currentReferences);
});

it('refreshes once, reads the batch and maps fields without replaying the rejected call', async () => {
  const f = fixture(); f.service.startPreparation(f.task.id); await open(f);
  await f.run('get_form_field_batch', getInput(f));
  const inputs: ModelInput[] = [];
  const r = runtime(f, async input => {
    inputs.push(input);
    if (inputs.length === 1) return call('get_form_field_batch', { ...getInput(f), taskVersion: f.context().taskVersion - 1 });
    if (inputs.length === 2) {
      expect(input.messages.some(m => m.content?.startsWith('VERSION_CONFLICT_RECOVERY_USED:'))).toBe(true);
      expect(data(input).applicationV2.currentReferences).toEqual({ ...f.context(), formSnapshotId: f.browser.observation.id });
      expect(JSON.parse(input.messages.find(m => m.role === 'tool')!.content!)).toMatchObject({ error: { currentVersion: f.context().taskVersion } });
      return call('get_form_field_batch', getInput(f));
    }
    if (inputs.length === 3) {
      const b = f.repo.list('formBatch').at(-1)!;
      return call('define_form_fields_batch', { ...f.context(), batchId: b.id, cursor: b.cursor,
        fields: b.activeIds.map(id => ({ id, category: 'FACT' })) });
    }
    return result('done');
  }, 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(inputs).toHaveLength(4);
  expect(f.app.material(f.task.id)!.formFields).toHaveLength(1);
  expect(f.repo.list('formBatch')[0]).toMatchObject({ cursor: 1, status: 'FINISHED' });
  expect(f.store.list('toolExecution').filter(t => t.workItemId === r.work.id).map(t => t.name)).toEqual(['get_form_field_batch', 'define_form_fields_batch']);
  expect(f.store.list('step').filter(s => s.kind === 'TOOL_CALL' && s.status === 'FAILED')).toHaveLength(1);
  expect(f.browser.clicks).toBe(0);
});

it('stops a second version conflict rather than continually refreshing', async () => {
  const f = fixture(); await open(f); let calls = 0;
  const r = runtime(f, async () => { calls++; return call('get_form_field_batch', { ...getInput(f), taskVersion: 999 }); }, 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(calls).toBe(2);
  expect(f.service.require('workItem', r.work.id)).toMatchObject({ status: 'FAILED', error: '内容已更新，请检查当前版本' });
  expect(f.repo.list('formBatch')).toHaveLength(0);
});

it('does not refresh a multi-call response or execute its remaining stale calls', async () => {
  const f = fixture(); await open(f); let calls = 0;
  const r = runtime(f, async () => {
    calls++;
    const first = call('get_form_field_batch', { ...getInput(f), taskVersion: 999 });
    first.message.tool_calls!.push(call('get_form_field_batch', getInput(f)).message.tool_calls![0]);
    return first;
  }, 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(calls).toBe(1);
  expect(f.repo.list('formBatch')).toHaveLength(0);
  expect(f.service.require('workItem', r.work.id).status).toBe('FAILED');
});

it('persists the recovery limit before a shutdown and does not retry it in the next Run', async () => {
  const f = fixture(); await open(f); let calls = 0;
  const controller = new AbortController();
  const r = runtime(f, async () => { calls++; return call('get_form_field_batch', { ...getInput(f), taskVersion: 999 }); }, 'MODEL',
    (_run, _session, event) => { if (event.type === 'TOOL_CALL_RESULT' && !controller.signal.aborted)
      controller.abort(new DomainError('SERVER_STOPPING', 'fixture shutdown')); });
  await r.rt.execute(r.work, r.run, controller.signal);
  expect(f.service.require('workItem', r.work.id).status).toBe('QUEUED');
  const cp = f.service.require('checkpoint', f.service.require('workItem', r.work.id).checkpointId!);
  expect(cp.messages.filter(m => m.content?.startsWith('VERSION_CONFLICT_RECOVERY_USED:'))).toHaveLength(1);
  const next = r.rt.claim()!;
  await r.rt.execute(next.work, next.run, signal());
  expect(calls).toBe(2);
  expect(f.service.require('workItem', r.work.id).status).toBe('FAILED');
});

it('keeps the refresh limit across a model-budget Run switch and retains completed receipts', async () => {
  const f = fixture(); await open(f); let calls = 0;
  const r = runtime(f, async () => {
    calls++;
    return calls <= 4 ? call('get_material_context', { taskId: f.task.id })
      : call('get_form_field_batch', { ...getInput(f), taskVersion: 999 });
  }, 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(calls).toBe(5);
  expect(f.service.require('workItem', r.work.id).status).toBe('QUEUED');
  const receipts = f.store.list('toolExecution');
  expect(receipts).toHaveLength(4);
  const next = r.rt.claim()!;
  await r.rt.execute(next.work, next.run, signal());
  expect(calls).toBe(6);
  expect(f.store.list('toolExecution')).toEqual(receipts);
  expect(f.service.require('workItem', r.work.id).status).toBe('FAILED');
});

it('does not reapply a committed field mapping after an interrupted execution', async () => {
  const f = fixture(); await open(f);
  const b = materialToolSpecs.get_form_field_batch.output.parse(await f.run('get_form_field_batch', getInput(f)));
  const controller = new AbortController(); let calls = 0;
  const r = runtime(f, async () => ++calls === 1 ? call('define_form_fields_batch', { ...f.context(), batchId: b.batchId, cursor: b.cursor,
    fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) }) : result('done'), 'MODEL',
    (_run, _session, event) => { if (event.type === 'TOOL_CALL_RESULT' && !controller.signal.aborted)
      controller.abort(new DomainError('SERVER_STOPPING', 'fixture shutdown')); });
  await r.rt.execute(r.work, r.run, controller.signal);
  const saved = f.app.material(f.task.id)!;
  expect(saved.formFields).toHaveLength(1);
  const next = r.rt.claim()!;
  await r.rt.execute(next.work, next.run, signal());
  expect(f.app.material(f.task.id)).toEqual(saved);
  expect(f.repo.list('formBatch')[0].receipts).toHaveLength(1);
  expect(f.store.list('toolExecution').filter(t => t.name === 'define_form_fields_batch')).toHaveLength(1);
});

it('does not rebind an existing batch after a real material change', async () => {
  const f = fixture(); await open(f);
  const b = materialToolSpecs.get_form_field_batch.output.parse(await f.run('get_form_field_batch', getInput(f)));
  const oldContext = f.context(), oldBatch = f.repo.get('formBatch', b.batchId)!;
  await f.run('save_resume_draft', { ...f.context(), resumeVersion: f.app.material(f.task.id)!.resumeVersion,
    resumeText: 'new resume', evidenceIds: [f.evidence.id], missing: [] });
  let calls = 0;
  const r = runtime(f, async () => ++calls === 1
    ? call('define_form_fields_batch', { ...oldContext, batchId: b.batchId, cursor: b.cursor,
      fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) })
    : call('get_form_field_batch', getInput(f)), 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(calls).toBe(2);
  expect(f.service.require('workItem', r.work.id).status).toBe('FAILED');
  expect(f.repo.get('formBatch', b.batchId)).toEqual(oldBatch);
  expect(f.app.material(f.task.id)!.formFields).toHaveLength(0);
  expect(f.app.material(f.task.id)!.resumeText).toBe('new resume');
});

it('restarts a stale batch after an explicit retry and retains saved answers', async () => {
  const f = fixture(); await open(f);
  const define = materialToolSpecs.get_form_field_batch.output.parse(await f.run('get_form_field_batch', getInput(f)));
  await f.run('define_form_fields_batch', { ...f.context(), batchId: define.batchId, cursor: define.cursor,
    fields: define.fields.map(c => ({ id: c.id, category: 'FACT' })) });
  const field = f.app.material(f.task.id)!.formFields[0];
  await f.run('save_form_answers', { ...f.context(), answers: [{ fieldId: field.id, fieldVersion: field.version,
    answer: 'Saved answer', evidenceIds: [f.evidence.id] }] });
  const previous = materialToolSpecs.get_form_field_batch.output.parse(await f.run('get_form_field_batch', {
    ...f.context(), phase: 'ANSWERS', formSnapshotId: f.browser.observation.id,
  }));
  await f.run('save_resume_draft', { ...f.context(), resumeVersion: f.app.material(f.task.id)!.resumeVersion,
    resumeText: 'updated resume', evidenceIds: [f.evidence.id], missing: [] });

  const failed = f.store.put('workItem', { ...f.service.require('workItem', f.work.id), status: 'FAILED', error: 'VERSION_CONFLICT' });
  f.service.execute('work.retry', failed.id, command({}, failed.version));
  const retried = f.service.require('workItem', failed.id);
  const current = f.context();
  const refreshed = materialToolSpecs.get_form_field_batch.output.parse(await f.app.execute(retried, 'get_form_field_batch', {
    ...current, phase: 'ANSWERS', formSnapshotId: f.browser.observation.id,
  }, signal()));

  expect(refreshed.batchId).not.toBe(previous.batchId);
  expect(refreshed).toMatchObject({ taskVersion: current.taskVersion, artifactVersion: current.artifactVersion, status: 'OPEN' });
  expect(refreshed.fields[0]).toMatchObject({ id: field.id, answer: 'Saved answer' });
  expect(f.app.material(f.task.id)!.formFields[0].answer).toBe('Saved answer');
  expect(f.service.require('workItem', failed.id).payload).toMatchObject({ retryFormBatch: false });
});

it('does not refresh a stale form reference', async () => {
  const f = fixture(); await open(f); let calls = 0;
  const r = runtime(f, async () => { calls++; return call('get_form_field_batch', { ...getInput(f), formSnapshotId: randomUUID() }); }, 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(calls).toBe(1);
  expect(f.service.require('workItem', r.work.id).error).toContain('FORM_REFERENCE_STALE');
});

it.each(['CANCELLED', 'generation'])('does not execute or refresh after losing ownership through %s', async mode => {
  const f = fixture(); await open(f); let calls = 0;
  const r = runtime(f, async () => {
    calls++;
    const work = f.service.require('workItem', f.work.id);
    f.store.put('workItem', mode === 'CANCELLED' ? { ...work, status: 'CANCELLED' } : { ...work, generation: work.generation + 1 });
    return call('get_form_field_batch', { ...getInput(f), taskVersion: 999 });
  }, 'MODEL');
  await r.rt.execute(r.work, r.run, signal());
  expect(calls).toBe(1);
  expect(f.repo.list('formBatch')).toHaveLength(0);
  expect(f.store.list('step').filter(s => s.kind === 'TOOL_CALL')).toHaveLength(0);
  expect(f.service.require('run', r.run.id).status).toBe('CANCELLED');
});

it('still rejects a submission authorized for an older material version', async () => {
  const f = fixture();
  const prepared = await f.authorize();
  await f.run('save_resume_draft', { ...f.context(), resumeVersion: f.app.material(f.task.id)!.resumeVersion,
    resumeText: 'changed after authorization', evidenceIds: [f.evidence.id], missing: [] });
  await expect(f.run('submit_application_form', prepared.input)).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  expect(f.browser.clicks).toBe(0);
  expect(f.repo.get('authorization', prepared.auth.id)).toEqual(prepared.auth);
});
