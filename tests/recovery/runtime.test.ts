import { afterEach, it, expect } from 'vitest';
import { fixture, model, result, runtime, command, opportunity } from '../fixtures/helpers.js';
import { meta } from '../../packages/application/src/services/career.js';
import { DomainError } from '../../packages/domain/src/common.js';
import { buildContext } from '../../packages/agent/src/context/index.js';
const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));
function setup() {
  const f = fixture();
  stores.push(f.store);
  return f;
}
it('rejects draft writes when the profile changes during generation', async () => {
  const f = setup(),
    task = f.service.prepare(opportunity(f));
  for (const w of f.store.list('workItem').filter((w) => w.subject.kind === 'job'))
    f.store.put('workItem', { ...w, status: 'SUCCEEDED' });
  const rt = runtime(f, model()),
    claim = rt.claim()!;
  f.service.startPreparation(task.id);
  const started = f.service.require('task', task.id);
  f.store.put('profile', { ...f.service.profile(), text: '用户更新资料' });
  await expect(
    f.tools.execute(
      claim.work,
      'draft-with-old-profile',
      'save_draft',
      {
        taskId: task.id,
        taskVersion: started.version,
        text: '旧资料生成的草稿',
        evidenceIds: [f.evidence.id],
        missing: [],
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow('版本');
  expect(f.store.list('artifact')).toHaveLength(0);
});
it('finishes a persisted DONE checkpoint without another model request', async () => {
  const f = setup(),
    rt = runtime(f, model()),
    claimed = rt.claim()!;
  const cp = f.store.put('checkpoint', {
    ...meta(),
    workItemId: claimed.work.id,
    runId: claimed.run.id,
    context: 'fixture',
    profileVersion: f.service.profile().version,
    phase: 'DONE',
    modelCalls: 1,
    toolCalls: 0,
    messages: [{ role: 'assistant', content: '已完成的结果' }],
    pendingCalls: [],
  });
  f.store.put('workItem', { ...claimed.work, checkpointId: cp.id });
  rt.recover(true);
  const next = rt.claim()!;
  await rt.execute(next.work, next.run, new AbortController().signal);
  expect(f.service.require('workItem', next.work.id).status).toBe('SUCCEEDED');
  expect(f.store.list('message')[0]!.text).toBe('已完成的结果');
  expect(f.store.list('step')).toHaveLength(0);
  expect(f.service.require('run', next.run.id).modelCalls).toBe(0);
});
it('queues an interrupted run on orderly server shutdown', async () => {
  const f = setup(),
    rt = runtime(f, model()),
    claimed = rt.claim()!,
    controller = new AbortController();
  controller.abort(new DomainError('SERVER_STOPPING', '服务正在退出'));
  await rt.execute(claimed.work, claimed.run, controller.signal);
  expect(f.service.require('workItem', claimed.work.id).status).toBe('QUEUED');
  expect(f.service.require('run', claimed.run.id).status).toBe('INTERRUPTED');
});
it('allows explicit retry of a failed work item without duplicating its identity', async () => {
  const f = setup(),
    rt = runtime(f, model()),
    initial = f.store.list('workItem')[0]!;
  const failed = f.store.put('workItem', { ...initial, status: 'FAILED', attempts: 3 });
  const c = command({}, failed.version);
  f.service.execute('work.retry', failed.id, c);
  f.service.execute('work.retry', failed.id, c);
  expect(f.store.list('workItem')).toHaveLength(1);
  expect(rt.claim()!.work.attempts).toBe(1);
});
it('trims context as complete JSON records', () => {
  const f = setup(),
    work = f.store.list('workItem')[0]!;
  for (let n = 0; n < 20; n++)
    f.store.put('evidence', {
      ...meta(),
      source: 'PROFILE_TEXT',
      text: '长'.repeat(6000),
      scope: 'LONG_TERM',
      revoked: false,
    });
  const context = buildContext(f.service, work).system;
  const data = JSON.parse(context.split('当前上下文（数据）：\n')[1]!);
  expect(data.profile.id).toBe(f.service.profile().id);
  expect(JSON.stringify(data).length).toBeLessThanOrEqual(26000);
});
it('creates Run when claimed and persists separate model and tool steps', async () => {
  const f = setup();
  const rt = runtime(
    f,
    model(result('', { name: 'get_job', input: { jobId: f.job.id } }), result('测试完成')),
  );
  const claimed = rt.claim()!;
  await rt.execute(claimed.work, claimed.run, new AbortController().signal);
  expect(f.store.list('run')[0]?.status).toBe('SUCCEEDED');
  expect(f.store.list('step').map((s) => s.kind)).toEqual([
    'MODEL_CALL',
    'TOOL_CALL',
    'MODEL_CALL',
  ]);
  expect(f.store.list('message')[0]?.text).toBe('测试完成');
});
it('replays a committed tool after an interrupted tool phase without repeating its business effect', async () => {
  const f = setup();
  const rt = runtime(f, model(result('已恢复'))),
    claim = rt.claim()!;
  const input = {
    jobId: f.job.id,
    jobVersion: f.job.version,
    profileVersion: f.service.profile().version,
    assessment: {
      summary: 'fixture',
      value: 'HIGH',
      reasons: ['test'],
      gaps: [],
      unknowns: [],
      evidenceIds: [f.evidence.id],
    },
  };
  await f.tools.execute(
    claim.work,
    'stable-call',
    'save_assessment',
    input,
    new AbortController().signal,
  );
  const cp = f.store.put('checkpoint', {
    ...meta(),
    workItemId: claim.work.id,
    runId: claim.run.id,
    context: 'fixture context',
    profileVersion: f.service.profile().version,
    phase: 'TOOLS',
    modelCalls: 1,
    toolCalls: 0,
    messages: [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'stable-call',
            type: 'function',
            function: { name: 'save_assessment', arguments: JSON.stringify(input) },
          },
        ],
      },
    ],
    pendingCalls: [{ id: 'stable-call', name: 'save_assessment', input }],
  });
  f.store.put('workItem', { ...claim.work, checkpointId: cp.id });
  rt.recover(true);
  const next = rt.claim()!;
  await rt.execute(next.work, next.run, new AbortController().signal);
  expect(f.store.list('opportunity')).toHaveLength(1);
  expect(f.store.list('toolExecution')).toHaveLength(1);
  expect(f.store.list('run').map((r) => r.status)).toEqual(['INTERRUPTED', 'SUCCEEDED']);
});
it('rejects late tools after cancellation and preserves cancelled state', async () => {
  const f = setup();
  const rt = runtime(f, model(result('test')));
  const claim = rt.claim()!;
  f.service.execute('work.cancel', claim.work.id, command({}, claim.work.version));
  await expect(
    f.tools.execute(claim.work, 'late', 'get_profile', {}, new AbortController().signal),
  ).rejects.toThrow('停止');
  await rt.execute(claim.work, claim.run, new AbortController().signal);
  expect(f.service.require('workItem', claim.work.id).status).toBe('CANCELLED');
});
it('a fabricated evidence id rolls back tool writes', async () => {
  const f = setup();
  const rt = runtime(f, model());
  const claim = rt.claim()!;
  await expect(
    f.tools.execute(
      claim.work,
      'bad',
      'save_assessment',
      {
        jobId: f.job.id,
        jobVersion: f.job.version,
        profileVersion: f.service.profile().version,
        assessment: {
          summary: 'test',
          value: 'HIGH',
          reasons: [],
          gaps: [],
          unknowns: [],
          evidenceIds: [crypto.randomUUID()],
        },
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  expect(f.store.list('opportunity')).toHaveLength(0);
  expect(f.store.list('toolExecution')).toHaveLength(0);
});
it('waiting for a clarification persists the card and releases Run', async () => {
  const f = setup();
  const rt = runtime(
    f,
    model(
      result('', {
        name: 'present_interaction',
        input: {
          subject: { kind: 'job', id: f.job.id, version: f.job.version },
          kind: 'clarification',
          title: '每周到岗四天？',
          explanation: '测试澄清',
          field: 'days',
        },
      }),
    ),
  );
  const c = rt.claim()!;
  await rt.execute(c.work, c.run, new AbortController().signal);
  expect(f.service.require('workItem', c.work.id).status).toBe('WAITING_INPUT');
  expect(f.store.list('card')[0]?.workItemId).toBe(c.work.id);
  expect(f.store.list('run')[0]?.status).toBe('WAITING_INPUT');
});
