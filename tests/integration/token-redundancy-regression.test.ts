import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup } from '../application-v2/helpers.js';
import { meta } from '../../packages/application/src/services/career.js';
import { buildContext, estimateTokenUpperBound } from '../../packages/agent/src/context/index.js';

it('measures request sections and repeated evidence, history and snapshots without generic deduplication', async () => {
  const f = setup();
  try {
    await f.run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
    const observation = f.browser.observation;
    const sizes = [244, 100, 22, 100, 12, 3, 4, 5, 2, 2, 2, 2, 2, 2, 7, 2, 22, 3, 3, 3];
    observation.controls = Array.from({ length: 30 }, (_, i) => ({ ...observation.controls[0], id: randomUUID(), fieldRef: `ref-${i}`,
      label: `Field ${i}`, type: i < 20 ? 'CHOICE' : i < 28 ? 'TEXT' : 'FILE',
      choices: Array.from({ length: sizes[i] ?? 0 }, (_, n) => `Synthetic option ${i}-${n}`),
      choiceValues: Array.from({ length: sizes[i] ?? 0 }, (_, n) => String(n)),
      choiceDisabled: Array.from({ length: sizes[i] ?? 0 }, () => false),
    }));
    f.repo.save('observation', observation);
    const observedReceipt = await f.run('read_application_form', { binding: observation.binding });
    const historyText = '用户要求按当前资料填写，未知事实保留缺失。';
    f.store.put('message', { ...meta(), sessionId: f.work.sessionId, role: 'user', text: historyText });
    const before = buildContext(f.service, f.work).system;
    const beforeTools = f.tools.definitions(f.work);
    const oldReceipt = JSON.stringify(observedReceipt);
    const materialReceipt = JSON.stringify(f.app.material(f.task.id));
    const messages = [{ role: 'user', content: historyText },
      { role: 'assistant', content: null, tool_calls: [{ id: 'stored-observation', type: 'function', function: {
        name: 'open_application_form', arguments: JSON.stringify({ taskId: f.task.id, jobId: f.job.id }),
      } }] }, { role: 'tool', content: oldReceipt, tool_call_id: 'stored-observation' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'stored-material', type: 'function', function: {
        name: 'get_material_context', arguments: JSON.stringify({ taskId: f.task.id }),
      } }] }, { role: 'tool', content: materialReceipt, tool_call_id: 'stored-material' },
      { role: 'user', content: historyText }];
    const batch = await f.run('get_form_field_batch', { ...f.context(), formSnapshotId: observation.id, phase: 'DEFINE' });
    const after = buildContext(f.service, f.work).system;
    const afterTools = f.tools.definitions(f.work);
    const beforeData = JSON.parse(before.split('当前上下文（数据）：\n')[1]);
    const afterData = JSON.parse(after.split('当前上下文（数据）：\n')[1]);
    const metrics = (value: unknown) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return { characters: text.length, utf8Bytes: estimateTokenUpperBound(text) };
    };
    const report = {
      measurement: 'synthetic request; bytes are conservative estimates, not measured tokens',
      system: { before: metrics(before), batch: metrics(after) },
      businessContext: { before: metrics(beforeData), batch: metrics(afterData) },
      toolDefinitions: { before: metrics(beforeTools), batch: metrics(afterTools) },
      messageHistory: metrics(messages), toolReceipt: metrics(oldReceipt), batchReceipt: metrics(batch),
      duplication: {
        profileEvidenceTextBytes: metrics(f.evidence.text).utf8Bytes,
        historyTextBytes: metrics(historyText).utf8Bytes,
        observationToolReceiptBytes: metrics(oldReceipt).utf8Bytes,
        sharedObservationFieldMetadataBytes: metrics(observation.controls.map(c => ({ id: c.id, label: c.label, required: c.required }))).utf8Bytes,
        fullObservationInSystemBytes: metrics(beforeData.applicationV2.observation).utf8Bytes,
        materialInContextAndReceiptBytes: metrics(materialReceipt).utf8Bytes,
      },
    };
    expect(observation.controls.flatMap(c => c.choices)).toHaveLength(542);
    const receiptFields = (observedReceipt as { fields: Array<{ id: string }>; attachments: Array<{ id: string }> });
    expect([...receiptFields.fields, ...receiptFields.attachments].map(c => c.id)).toEqual(observation.controls.map(c => c.id));
    expect(report.system.batch.utf8Bytes).toBeLessThan(report.system.before.utf8Bytes);
    expect(report.toolDefinitions.batch.utf8Bytes).toBeLessThan(report.toolDefinitions.before.utf8Bytes);
    expect(beforeData.profile.text).toBe(f.evidence.text);
    expect(JSON.stringify(beforeData.applicationV2.material)).toBe(materialReceipt);
    expect(beforeData.evidence.some((e: { text: string }) => e.text === f.evidence.text)).toBe(true);
    expect(afterData.profile.text).toBe(f.evidence.text);
    expect(afterData.recentMessages.some((m: { text: string }) => m.text === historyText)).toBe(true);
    expect(afterData.applicationV2.observation.controls.length).toBeLessThanOrEqual(8);
    console.log('TOKEN_REDUNDANCY_AUDIT', JSON.stringify(report));
  } finally { f.store.close(); }
});
