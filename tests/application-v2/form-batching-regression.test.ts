import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup } from './helpers.js';
import { materialToolSpecs } from '../../packages/contracts/src/tools/materials.js';
import { ApplicationV2Service } from '../../packages/application/src/services/application-v2.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach(s => s.close()));
async function batchingFixture() {
  const f = setup(); stores.push(f.store);
  await f.run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
  const observation = f.browser.observation;
  const sizes = [244, 100, 22, 100, 12, 3, 4, 5, 2, 2, 2, 2, 2, 2, 7, 2, 22, 3, 3, 3];
  observation.controls = Array.from({ length: 30 }, (_, i) => ({ ...observation.controls[0],
    id: randomUUID(), fieldRef: `field-${i}`, label: `Field ${i}`, required: true,
    type: i < 20 ? 'CHOICE' as const : i < 28 ? 'TEXT' as const : 'FILE' as const,
    choices: Array.from({ length: sizes[i] ?? 0 }, (_, n) => `Option ${i}-${n}`),
    choiceValues: Array.from({ length: sizes[i] ?? 0 }, (_, n) => String(n)),
    choiceDisabled: Array.from({ length: sizes[i] ?? 0 }, () => false),
  }));
  f.repo.save('observation', observation);
  const get = async (phase: 'DEFINE' | 'ANSWERS' = 'DEFINE') => materialToolSpecs.get_form_field_batch.output.parse(
    await f.run('get_form_field_batch', { ...f.context(), formSnapshotId: observation.id, phase }));
  return { ...f, observation, get };
}

it('maps 30 controls and 542 choices in batches, applies definitions once and replays receipts', async () => {
  const f = await batchingFixture();
  expect(f.observation.controls.flatMap(c => c.choices)).toHaveLength(542);
  const initialVersion = f.app.material(f.task.id)!.version;
  let b = await f.get();
  expect(b.fields).toHaveLength(8);
  expect(b.fields[0].choices).toEqual([]);
  const query = await f.run('get_form_field_choices', { taskId: f.task.id, batchId: b.batchId, fieldId: b.fields[0].id, query: 'Option 0-', offset: 0 });
  expect(query).toMatchObject({ total: 244, nextOffset: 20 });
  const input = { ...f.context(), batchId: b.batchId, cursor: b.cursor, fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) };
  const first = await f.run('define_form_fields_batch', input);
  expect(await f.run('define_form_fields_batch', input)).toEqual(first);
  await expect(f.run('define_form_fields_batch', { ...input, fields: input.fields.map(c => ({ ...c, category: 'PREFERENCE' })) })).rejects.toThrow('TOOL_CONFLICT');
  expect(f.app.material(f.task.id)!.formFields).toEqual([]);
  expect(f.tools.definitions(f.work).some(t => String(t.name) === 'fill_application_form')).toBe(false);
  // A new service uses the persisted cursor rather than restarting the batch.
  new ApplicationV2Service(f.service, f.repo, f.browser, { render: async () => new Uint8Array(), close: async () => {} });
  while ((b = await f.get()).next) {
    await f.run('define_form_fields_batch', { ...f.context(), batchId: b.batchId, cursor: b.cursor,
      fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) });
  }
  const material = f.app.material(f.task.id)!;
  expect(material.version).toBe(initialVersion + 1);
  expect(material.formFields).toHaveLength(28);
  expect(material.formFields[0].choices).toHaveLength(244);
  expect(f.browser.clicks).toBe(0);
});

it('rejects omissions and stale snapshots without applying partial definitions', async () => {
  const f = await batchingFixture(), b = await f.get();
  await expect(f.run('define_form_fields_batch', { ...f.context(), batchId: b.batchId, cursor: 0,
    fields: b.fields.slice(1).map(c => ({ id: c.id, category: 'FACT' })) })).rejects.toThrow('FORM_REFERENCE_STALE');
  f.repo.save('observation', { ...f.observation, id: randomUUID() });
  await expect(f.run('define_form_fields_batch', { ...f.context(), batchId: b.batchId, cursor: 0,
    fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) })).rejects.toThrow('FORM_REFERENCE_STALE');
  expect(f.app.material(f.task.id)!.formFields).toHaveLength(0);
});

it('rolls back an entire answer batch and advances missing answers exactly once', async () => {
  const f = await batchingFixture();
  let b = await f.get();
  while (b.next) {
    await f.run('define_form_fields_batch', { ...f.context(), batchId: b.batchId, cursor: b.cursor,
      fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) });
    b = await f.get();
  }
  b = await f.get('ANSWERS');
  const input = { ...f.context(), batchId: b.batchId, cursor: b.cursor, answers: b.fields.map(c => ({
    fieldId: c.id, fieldVersion: c.fieldVersion!, answer: '', evidenceIds: [], responseIds: [], missingReasons: ['资料未提供'],
  })) };
  const before = f.app.material(f.task.id)!;
  await expect(f.run('save_form_answers_batch', { ...input, answers: input.answers.map((a, i) => i === 1 ? { ...a, fieldVersion: 999 } : a) })).rejects.toThrow('MATERIAL_FIELD_CONFLICT');
  expect(f.app.material(f.task.id)).toEqual(before);
  const receipt = await f.run('save_form_answers_batch', input);
  expect(await f.run('save_form_answers_batch', input)).toEqual(receipt);
  expect((await f.get('ANSWERS')).cursor).toBe(b.fields.length);
  expect(f.app.material(f.task.id)!.formFields[0].missingReasons).toEqual(['资料未提供']);
});

it('keeps an oversized single answer intact and does not allow skipping an unfinished mapping phase', async () => {
  const f = await batchingFixture();
  const control = f.observation.controls[0];
  Object.assign(control, { type: 'TEXT', choices: [], choiceValues: [], choiceDisabled: [] });
  f.repo.save('observation', f.observation);
  let b = await f.get();
  await expect(f.get('ANSWERS')).rejects.toMatchObject({ code: 'FORM_REFERENCE_STALE' });
  while (b.next) {
    await f.run('define_form_fields_batch', { ...f.context(), batchId: b.batchId, cursor: b.cursor,
      fields: b.fields.map(c => ({ id: c.id, category: 'FACT' })) });
    b = await f.get();
  }
  const a = f.app.material(f.task.id)!;
  const longAnswer = '中'.repeat(2000);
  f.repo.save('material', { ...a, version: a.version + 1, formFields: a.formFields.map((c, i) => i ? c : {
    ...c, answer: longAnswer, status: 'DRAFT', evidenceIds: [f.evidence.id],
  }) });
  b = await f.get('ANSWERS');
  expect(b.fields).toHaveLength(1);
  expect(b.fields[0].answer).toBe(longAnswer);
  expect(Buffer.byteLength(JSON.stringify(b.fields), 'utf8')).toBeGreaterThan(4096);
  expect(f.browser.clicks).toBe(0);
});
