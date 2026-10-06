import { afterEach, it, expect } from 'vitest';
import { fixture, opportunity, command } from '../fixtures/helpers.js';
import { meta, cardOptions } from '../../packages/application/src/services/career.js';
import { DomainError } from '../../packages/domain/src/common.js';
import { changeOffer } from '../../packages/domain/src/offer/index.js';
import type { Offer } from '../../packages/contracts/src/domain/career.js';
import { excludedTitle } from '../../packages/domain/src/profile/index.js';
const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));
function setup() {
  const f = fixture();
  stores.push(f.store);
  return f;
}
it('uses confirmed title exclusions without inferring dislike', () => {
  const f = setup();
  const profile = f.service.profile();
  const entry = {
    key: 'exclude',
    value: 'TypeScript,Sales',
    kind: 'hard_constraint' as const,
    confirmed: false,
    scope: 'JOB_SEARCH' as const,
    evidenceIds: [f.evidence.id],
    strength: 0,
    confidence: 'unknown' as const,
  };
  expect(excludedTitle({ ...profile, entries: [entry] }, f.job)).toBeUndefined();
  const saved = f.store.put('profile', { ...profile, entries: [{ ...entry, confirmed: true }] });
  f.service.reassess(saved.version);
  expect(f.store.list('opportunity')[0]).toMatchObject({
    interest: 'UNKNOWN',
    handling: 'NEW',
    assessment: { value: 'LOW' },
  });
  expect(f.store.list('card')).toHaveLength(0);
  expect(f.store.list('opportunity')[0]!.assessment.evidenceIds).toEqual([f.evidence.id]);
});
it('queues work without creating a run and deduplicates job versions', () => {
  const f = setup();
  expect(f.store.list('workItem')).toHaveLength(1);
  expect(f.store.list('run')).toHaveLength(0);
  f.service.upsertJob({
    title: f.job.title,
    company: f.job.company,
    text: f.job.text,
    sourceId: 'manual',
    sourceKey: 'fixture',
  });
  expect(f.store.list('workItem')).toHaveLength(1);
});
it('replays commands and rejects conflicting reuse', () => {
  const f = setup(),
    o = opportunity(f),
    c = command({ action: 'later' }, o.version);
  const first = f.service.execute('opportunity.feedback', o.id, c);
  expect(f.service.execute('opportunity.feedback', o.id, c)).toEqual(first);
  expect(f.store.list('feedback')).toHaveLength(1);
  expect(() =>
    f.service.execute('opportunity.feedback', o.id, { ...c, input: { action: 'dislike' } }),
  ).toThrow(DomainError);
});
it('later does not infer dislike or produce preference evidence', () => {
  const f = setup(),
    o = opportunity(f);
  f.service.execute('opportunity.feedback', o.id, command({ action: 'later' }, o.version));
  expect(f.service.require('opportunity', o.id)).toMatchObject({
    interest: 'UNKNOWN',
    handling: 'LATER',
  });
  expect(f.store.list('evidence')).toHaveLength(1);
});
it('archives a disliked opportunity without creating another pending reminder', () => {
  const f = setup(),
    o = opportunity(f),
    card = f.service.makeOpportunityCard(o);
  f.service.execute('interaction.respond', card.id, command({ optionId: 'dislike' }, card.version));
  expect(f.service.require('opportunity', o.id)).toMatchObject({
    interest: 'DISLIKE',
    handling: 'ARCHIVED',
  });
  expect(f.store.list('card').filter((c) => c.status === 'OPEN')).toHaveLength(0);
  expect(f.store.list('notification').every((n) => !!n.handledAt)).toBe(true);
});
it('card choices prepare a single task and cannot be replayed with a new command', () => {
  const f = setup(),
    o = opportunity(f),
    card = f.service.makeOpportunityCard(o),
    c = command({ optionId: 'prepare' }, card.version);
  const t = f.service.execute('interaction.respond', card.id, c);
  expect(f.service.execute('interaction.respond', card.id, c)).toEqual(t);
  expect(f.store.list('task')).toHaveLength(1);
  expect(() =>
    f.service.execute(
      'interaction.respond',
      card.id,
      command({ optionId: 'prepare' }, card.version),
    ),
  ).toThrow();
});
it('stale cards do not overwrite a newer opportunity', () => {
  const f = setup(),
    o = opportunity(f),
    card = f.service.makeOpportunityCard(o);
  f.store.put('opportunity', { ...o, interest: 'LIKE' });
  expect(() =>
    f.service.execute(
      'interaction.respond',
      card.id,
      command({ optionId: 'dislike' }, card.version),
    ),
  ).toThrow();
  expect(f.service.require('opportunity', o.id).interest).toBe('LIKE');
});
it('missing material prevents confirmation and transaction keeps card open', () => {
  const f = setup(),
    o = opportunity(f);
  const task = f.service.prepare(o);
  const a = f.store.put('artifact', {
    ...meta(),
    taskId: task.id,
    text: '测试草稿',
    evidenceIds: [f.evidence.id],
    missing: ['到岗时间'],
    status: 'DRAFT',
  });
  const t = f.store.put('task', { ...task, status: 'NEEDS_REVIEW', artifactId: a.id });
  const c = f.service.makeTaskCard(t);
  expect(() =>
    f.service.execute(
      'interaction.respond',
      c.id,
      command({ optionId: 'confirm_material', confirmed: true }, c.version),
    ),
  ).toThrow('补充');
  expect(f.service.require('card', c.id).status).toBe('OPEN');
});
it('full material to manual application path has an explicit confirmation boundary', () => {
  const f = setup(),
    o = opportunity(f);
  const job = f.store.put('job', { ...f.job, url: 'https://example.com/apply' });
  const op = f.store.put('opportunity', { ...o, jobVersion: job.version });
  const task = f.service.prepare(op);
  const artifact = f.store.put('artifact', {
    ...meta(),
    taskId: task.id,
    text: '测试材料',
    evidenceIds: [f.evidence.id],
    missing: [],
    status: 'DRAFT',
  });
  const t = f.store.put('task', { ...task, status: 'NEEDS_REVIEW', artifactId: artifact.id });
  const card = f.service.makeTaskCard(t);
  f.service.execute(
    'interaction.respond',
    card.id,
    command({ optionId: 'confirm_material', confirmed: true }, card.version),
  );
  const ready = f.service.require('task', t.id);
  f.service.execute('task.open', t.id, command({}, ready.version));
  expect(f.store.list('application')).toHaveLength(0);
  const confirm = f.store.list('card').find((c) => c.subject.id === t.id && c.status === 'OPEN')!;
  f.service.execute(
    'interaction.respond',
    confirm.id,
    command({ optionId: 'confirm_applied', confirmed: true }, confirm.version),
  );
  expect(f.store.list('application')).toHaveLength(1);
  expect(f.service.require('task', t.id).status).toBe('COMPLETED');
  const app = f.store.list('application')[0]!;
  const unknown = { status: 'unknown' as const };
  const offer = f.service.execute(
    'offer.create',
    app.id,
    command(
      {
        title: '虚构验收 Offer',
        evidence: '虚构录用通知，用于自动测试',
        conditions: {
          location: unknown,
          salary: unknown,
          currency: unknown,
          period: unknown,
          workMode: unknown,
          startDate: unknown,
          deadline: unknown,
        },
      },
      app.version,
    ),
  ) as Offer;
  const sessionId = f.service.session({ kind: 'task', id: t.id, version: t.version }).id;
  expect(f.service.session({ kind: 'application', id: app.id, version: app.version }).id).toBe(
    sessionId,
  );
  expect(f.service.session({ kind: 'offer', id: offer.id, version: offer.version }).id).toBe(
    sessionId,
  );
});
it('Offer attitude stays separate from acceptance', () => {
  const f = setup();
  const u = { status: 'unknown' as const };
  const o: Offer = {
    ...meta(),
    applicationId: crypto.randomUUID(),
    title: '测试 Offer',
    conditions: {
      location: u,
      salary: u,
      salaryAmount: u,
      currency: u,
      period: u,
      workMode: u,
      startDate: u,
      deadline: u,
    },
    attitude: 'UNRATED',
    decision: 'UNDECIDED',
    reasons: [],
    evidence: 'fixture',
  };
  expect(changeOffer(o, 'offer_like')).toMatchObject({ attitude: 'LIKE', decision: 'UNDECIDED' });
  expect(() => changeOffer(o, 'offer_accept')).toThrow();
  expect(changeOffer(o, 'offer_accept', true)).toMatchObject({
    attitude: 'UNRATED',
    decision: 'ACCEPTED',
  });
});
