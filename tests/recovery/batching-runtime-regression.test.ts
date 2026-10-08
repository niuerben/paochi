import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from '../application-v2/helpers.js';
import { meta } from '../../packages/application/src/services/career.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { buildContext } from '../../packages/agent/src/context/index.js';
import type { ModelInput, ModelPort, ModelResult } from '../../packages/application/src/ports/model.js';
import { materialToolSpecs } from '../../packages/contracts/src/tools/materials.js';
import { DomainError } from '../../packages/domain/src/common.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach(s => s.close()));
const response = (argumentsText?: string, finishReason = 'tool_calls'): ModelResult => ({ model: 'fixture', inputTokens: 100, outputTokens: 50,
  finishReason, streamCompleted: true, message: { role: 'assistant', content: argumentsText === undefined ? '让我调用工具' : null,
    ...(argumentsText === undefined ? {} : { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: 'define_form_fields_batch', arguments: argumentsText } }] }) } });
async function rig(count: number, complete: ModelPort['complete']) {
  const f = setup(); stores.push(f.store);
  for (const w of f.store.list('workItem').filter(w => w.id !== f.work.id)) f.store.put('workItem', { ...w, status: 'SUCCEEDED' });
  await f.run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
  const observation = f.browser.observation;
  observation.controls = Array.from({ length: count }, (_, i) => ({ ...observation.controls[0], id: randomUUID(), fieldRef: `field-${i}`, label: `Field ${i}` }));
  f.repo.save('observation', observation);
  const get = async () => materialToolSpecs.get_form_field_batch.output.parse(await f.run('get_form_field_batch', {
    ...f.context(), phase: 'DEFINE', formSnapshotId: observation.id,
  }));
  const b = await get();
  const run = f.store.put('run', { ...meta(), workItemId: f.work.id, sessionId: f.work.sessionId, generation: 1, status: 'RUNNING', modelCalls: 0, toolCalls: 0 });
  const cp = f.store.put('checkpoint', { ...meta(), workItemId: f.work.id, runId: run.id, messages: [{ role: 'user', content: '继续本批' }],
    context: buildContext(f.service, f.work).system, profileVersion: f.service.profile().version, phase: 'MODEL', modelCalls: 0, toolCalls: 0, pendingCalls: [] });
  const work = f.store.put('workItem', { ...f.work, lastRunId: run.id, checkpointId: cp.id });
  const runtime = new AgentRuntime(f.service, { configured: true, complete }, f.tools, () => {});
  return { ...f, work, runtime, runtimeRun: run, batch: b, get };
}

it('parses all calls before any write and retains failed raw responses and token usage', async () => {
  let f: Awaited<ReturnType<typeof rig>>;
  let calls = 0;
  f = await rig(8, async () => {
    calls++;
    const r = response('{"unfinished":');
    r.message.tool_calls!.unshift({ id: randomUUID(), type: 'function', function: { name: 'define_form_fields_batch', arguments: JSON.stringify({
      ...f.context(), batchId: f.batch.batchId, cursor: 0, fields: f.batch.fields.map(c => ({ id: c.id, category: 'FACT' })),
    }) } });
    return r;
  });
  await f.runtime.execute(f.work, f.runtimeRun, signal());
  expect(calls).toBe(3);
  expect(f.store.list('toolExecution')).toHaveLength(0);
  expect(f.app.material(f.task.id)!.formFields).toHaveLength(0);
  expect(f.repo.get('formBatch', f.batch.batchId)).toMatchObject({ cursor: 0, retries: 2, status: 'FAILED' });
  const steps = f.store.list('step').filter(s => s.kind === 'MODEL_CALL');
  expect(steps).toHaveLength(3);
  expect(steps.every(s => s.status === 'FAILED' && JSON.stringify(s.output).includes('unfinished'))).toBe(true);
  expect(f.store.list('usage').filter(u => u.runId === f.runtimeRun.id)).toHaveLength(3);
  expect(f.store.list('usage').filter(u => u.runId === f.runtimeRun.id).every(u => u.failed && u.outputTokens === 50)).toBe(true);
  expect(f.service.require('workItem', f.work.id).status).toBe('FAILED');
});

it('halves only the pending batch on length termination and stops after two retries', async () => {
  const requests: ModelInput[] = [];
  const f = await rig(8, async input => { requests.push(input); return response('{"unfinished":', 'length'); });
  await f.runtime.execute(f.work, f.runtimeRun, signal());
  expect(requests.map(r => r.maxOutputTokens)).toEqual([8192, 8192, 8192]);
  const sizes = requests.map(r => JSON.parse(r.system.split('当前上下文（数据）：\n')[1]).applicationV2.observation.controls.length);
  expect(sizes).toEqual([8, 4, 2]);
  expect(f.repo.get('formBatch', f.batch.batchId)).toMatchObject({ cursor: 0, size: 2, retries: 2, status: 'FAILED' });
  expect(f.browser.clicks).toBe(0);
});

it('raises a single field to 16384 once and never raises malformed JSON alone', async () => {
  for (const reason of ['length', 'tool_calls']) {
    const budgets: Array<number | undefined> = [];
    const f = await rig(1, async input => { budgets.push(input.maxOutputTokens); return response('{', reason); });
    await f.runtime.execute(f.work, f.runtimeRun, signal());
    expect(budgets).toEqual(reason === 'length' ? [8192, 16384] : [8192, 8192, 8192]);
    expect(f.repo.get('formBatch', f.batch.batchId)?.status).toBe('FAILED');
  }
});

it.each(['text', 'stream', 'schema'])('stops %s failures without executing partial tools', async mode => {
  const f = await rig(1, async () => {
    if (mode === 'text') return response();
    if (mode === 'stream') return { ...response('{}'), streamCompleted: false };
    return response('{}');
  });
  await f.runtime.execute(f.work, f.runtimeRun, signal());
  expect(f.store.list('toolExecution')).toHaveLength(0);
  expect(f.store.list('step').filter(s => s.kind === 'MODEL_CALL')).toHaveLength(mode === 'text' ? 2 : 1);
  const expected = mode === 'text' ? 'MODEL_TOOL_REQUIRED' : mode === 'stream' ? 'MODEL_STREAM_INCOMPLETE' : 'MODEL_TOOL_VALIDATION_FAILED';
  expect(f.service.require('workItem', f.work.id).error).toContain(expected);
});

it('preserves retry counters across an interrupted Run and checkpoint recovery', async () => {
  let controller = new AbortController(), calls = 0;
  const f = await rig(8, async () => {
    calls++;
    if (calls === 2) { controller.abort(new DomainError('SERVER_STOPPING', 'fixture shutdown')); throw controller.signal.reason; }
    return response('{');
  });
  await f.runtime.execute(f.work, f.runtimeRun, controller.signal);
  expect(f.repo.get('formBatch', f.batch.batchId)?.retries).toBe(1);
  expect(f.service.require('workItem', f.work.id).status).toBe('QUEUED');
  controller = new AbortController();
  const next = f.runtime.claim()!;
  await f.runtime.execute(next.work, next.run, controller.signal);
  expect(calls).toBe(4);
  expect(f.repo.get('formBatch', f.batch.batchId)).toMatchObject({ retries: 2, status: 'FAILED' });
  expect(f.service.require('workItem', f.work.id).status).toBe('FAILED');
});

it('ends a business version failure without regenerating or reopening the browser', async () => {
  let f: Awaited<ReturnType<typeof rig>>, calls = 0;
  f = await rig(1, async () => { calls++; return response(JSON.stringify({ ...f.context(), batchId: f.batch.batchId, cursor: 99,
    fields: f.batch.fields.map(c => ({ id: c.id, category: 'FACT' })) })); });
  await f.runtime.execute(f.work, f.runtimeRun, signal());
  expect(calls).toBe(1);
  expect(f.app.material(f.task.id)!.formFields).toHaveLength(0);
  expect(f.service.require('workItem', f.work.id).error).toContain('FORM_REFERENCE_STALE');
  expect(f.repo.get('formBatch', f.batch.batchId)?.retries).toBe(0);
});

it('continues mapping and missing answers across budgeted Runs without repeating completed batches', async () => {
  let f: Awaited<ReturnType<typeof rig>>;
  f = await rig(28, async () => {
    const b = f.repo.list('formBatch').at(-1)!;
    let name: string, input: unknown;
    if (!b.activeIds.length && b.status === 'OPEN' || b.phase === 'DEFINE' && b.status === 'FINISHED') {
      name = 'get_form_field_batch'; input = { ...f.context(), formSnapshotId: f.browser.observation.id,
        phase: b.status === 'FINISHED' ? 'ANSWERS' : b.phase };
    } else if (b.phase === 'DEFINE') {
      name = 'define_form_fields_batch'; input = { ...f.context(), batchId: b.id, cursor: b.cursor,
        fields: b.activeIds.map(id => ({ id, category: 'FACT' })) };
    } else if (b.status === 'OPEN') {
      name = 'save_form_answers_batch'; input = { ...f.context(), batchId: b.id, cursor: b.cursor,
        answers: b.activeIds.map(id => ({ fieldId: id, fieldVersion: f.app.material(f.task.id)!.formFields.find(c => c.id === id)!.version,
          answer: '', evidenceIds: [], responseIds: [], missingReasons: ['资料未提供'] })) };
    } else return { ...response(), finishReason: 'stop' };
    const r = response(JSON.stringify(input)); r.message.tool_calls![0].function.name = name; return r;
  });
  let work = f.work, run = f.runtimeRun, runs = 0;
  do {
    await f.runtime.execute(work, run, signal()); runs++;
    if (f.service.require('workItem', work.id).status !== 'QUEUED') break;
    const next = f.runtime.claim()!; work = next.work; run = next.run;
  } while (runs < 10);
  expect(runs).toBeGreaterThan(1);
  expect(f.service.require('workItem', work.id).status).toBe('WAITING_INPUT');
  expect(f.repo.list('formBatch').map(b => [b.phase, b.cursor, b.status])).toEqual([['DEFINE', 28, 'FINISHED'], ['ANSWERS', 28, 'FINISHED']]);
  expect(f.app.material(f.task.id)!.formFields.every(c => c.version === 2 && c.missingReasons.length === 1)).toBe(true);
  expect(f.repo.list('formBatch')[0].receipts).toHaveLength(4);
  expect(f.repo.list('formBatch')[1].receipts).toHaveLength(4);
  expect(f.store.list('run').every(r => r.modelCalls <= 5 && r.toolCalls <= 8)).toBe(true);
  expect(f.browser.clicks).toBe(0);
});
