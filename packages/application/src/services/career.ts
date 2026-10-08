import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../ports/store.js';
import type { Entity, Kind } from '../../../contracts/src/domain/index.js';
import { type Command, type Subject } from '../../../contracts/src/common/index.js';
import { type Card, respondInput } from '../../../contracts/src/interaction/index.js';
import {
  importProfileInput,
  confirmProfileInput,
  importJobInput,
  offerInput,
  followUpInput,
  messageInput,
} from '../../../contracts/src/api/index.js';
import {
  type Opportunity,
  type Task,
  type Offer,
  scope,
} from '../../../contracts/src/domain/career.js';
import { DomainError, requireVersion } from '../../../domain/src/common.js';
import { feedbackOpportunity } from '../../../domain/src/opportunity/index.js';
import { transitionTask } from '../../../domain/src/preparation/index.js';
import { changeOffer } from '../../../domain/src/offer/index.js';
import { excludedTitle } from '../../../domain/src/profile/index.js';
import type { ApplicationV2Service } from './application-v2.js';

export const now = () => new Date().toISOString();
export const meta = () => ({ id: randomUUID(), version: 1, createdAt: now(), updatedAt: now() });
const button = (
  intent: Card['options'][number]['intent'],
  label: string,
  requiresConfirmation = false,
) => ({ id: intent, intent, label, requiresConfirmation });
export const cardOptions = {
  opportunity: [
    button('prepare', '准备投递'),
    button('later', '稍后'),
    button('dislike', '不感兴趣'),
    button('like', '喜欢'),
    button('explain', '为什么推荐'),
  ],
  task: [
    button('confirm_material', '确认材料', true),
    button('revise_material', '继续修改'),
    button('cancel_task', '取消任务'),
  ],
  application: [button('confirm_applied', '我已提交', true), button('revise_material', '检查材料')],
  offer: [
    button('offer_like', '喜欢'),
    button('offer_dislike', '不喜欢'),
    button('offer_mixed', '继续比较'),
    button('dismiss', '暂不评价'),
    button('offer_accept', '接受', true),
    button('offer_decline', '拒绝', true),
    button('offer_consider', '继续考虑'),
  ],
  proposal: [button('confirm_proposal', '确认修改', true), button('reject_proposal', '保留原设置')],
  clarification: [
    button('clarify_once', '仅这次可以'),
    button('clarify_global', '以后也可以', true),
    button('clarify_no', '不接受'),
    button('dismiss', '暂不决定'),
  ],
};
export class CareerService {
  applicationV2?: ApplicationV2Service;
  constructor(readonly store: Store) {
    this.initialize();
  }
  private initialize() {
    if (!this.store.list('profile').length)
      this.store.put('profile', { ...meta(), text: '', entries: [] });
    if (!this.store.list('policy').length)
      this.store.put('policy', {
        ...meta(),
        timezone: 'Asia/Singapore',
        quietStart: 22,
        quietEnd: 8,
        opportunityLimit: 2,
        clarificationLimit: 1,
        paused: false,
      });
    if (!this.store.list('triggerRule').length) {
      for (const [kind, intervalMs] of [
        ['SOURCE', 7200000],
        ['DEADLINE', 60000],
      ] as const)
        this.store.put('triggerRule', {
          ...meta(),
          kind,
          intervalMs,
          enabled: true,
          nextAt: now(),
        });
    }
  }
  profile() {
    return this.store.list('profile')[0]!;
  }
  require<K extends Kind>(kind: K, id: string): Entity<K> {
    const e = this.store.get(kind, id);
    if (!e) throw new DomainError('NOT_FOUND', '找不到这项内容', 404);
    return e;
  }
  session(subject: Subject) {
    // Preparation, application and its offers share the preparation session.
    if (subject.kind === 'offer') {
      const offer = this.require('offer', subject.id);
      const application = this.require('application', offer.applicationId);
      const task = this.require('task', application.taskId);
      subject = { kind: 'task', id: task.id, version: task.version };
    } else if (subject.kind === 'application') {
      const application = this.require('application', subject.id);
      const task = this.require('task', application.taskId);
      subject = { kind: 'task', id: task.id, version: task.version };
    }
    const old = this.store
      .list('session')
      .find((s) => s.subject.kind === subject.kind && s.subject.id === subject.id);
    return (
      old ??
      this.store.put('session', {
        ...meta(),
        subject,
        title: subject.kind === 'conversation' ? '与求职 Agent 对话' : subject.kind,
        summary: '',
        summaryThrough: 0,
      })
    );
  }
  enqueue(
    subject: Subject,
    workflow: 'scan-opportunities' | 'prepare-and-apply',
    reason: string,
    payload: Record<string, unknown> = {},
    dedupeKey: string = randomUUID(),
  ) {
    return this.store.once(`trigger:${dedupeKey}`, { subject, workflow, reason, payload }, () => {
      const session = this.session(subject);
      const w = this.store.put('workItem', {
        ...meta(),
        sessionId: session.id,
        workflow,
        subject,
        reason,
        payload,
        dedupeKey,
        status: 'QUEUED',
        generation: 0,
        attempts: 0,
      });
      this.store.put('triggerOccurrence', {
        ...meta(),
        key: dedupeKey,
        kind: reason,
        workItemId: w.id,
      });
      return w;
    });
  }
  execute(action: string, target: string | undefined, c: Command): unknown {
    return this.store.once(
      `command:${c.operationId}`,
      { action, target, expectedVersion: c.expectedVersion, input: c.input },
      () => this.dispatch(action, target, c),
    );
  }
  private dispatch(action: string, target: string | undefined, c: Command): unknown {
    if (action === 'profile.import') {
      const input = importProfileInput.parse(c.input);
      const p = this.profile();
      const saved = this.store.put('profile', { ...p, text: input.text });
      this.store.put('evidence', {
        ...meta(),
        source: 'PROFILE_TEXT',
        text: input.text,
        scope: 'LONG_TERM',
        revoked: false,
      });
      return this.enqueue(
        { kind: 'profile', id: p.id, version: saved.version },
        'scan-opportunities',
        'profile-import',
        { text: input.text },
        `profile:${saved.version}`,
      );
    }
    if (action === 'profile.confirm') {
      const input = confirmProfileInput.parse(c.input);
      const p = this.profile();
      requireVersion(p.version, c.expectedVersion);
      const entries = input.entries.map((entry) => {
        this.validateEvidence(entry.evidenceIds);
        const evidenceIds = entry.evidenceIds.length
          ? entry.evidenceIds
          : [
              this.store.put('evidence', {
                ...meta(),
                source: 'USER',
                text: `${entry.key}: ${entry.value}`,
                scope: entry.scope,
                revoked: false,
              }).id,
            ];
        return { ...entry, evidenceIds, confirmed: true, confidence: 'confirmed' as const };
      });
      const saved = this.store.put('profile', { ...p, entries });
      this.reassess(saved.version);
      return saved;
    }
    if (action === 'job.import') {
      const input = importJobInput.parse(c.input);
      return this.upsertJob({ ...input, sourceId: 'manual', sourceKey: input.url ?? randomUUID() });
    }
    if (action === 'opportunity.feedback') {
      const o = this.require('opportunity', target!);
      requireVersion(o.version, c.expectedVersion);
      const input = z
        .object({
          action: z.enum(['like', 'dislike', 'later', 'prepare']),
          text: z.string().default(''),
          reasons: z.array(z.string()).default([]),
          scope: scope.default('SUBJECT'),
        })
        .parse(c.input);
      const result = this.store.put('opportunity', feedbackOpportunity(o, input.action));
      this.recordFeedback(
        { kind: 'opportunity', id: o.id, version: result.version },
        input.action,
        input.text,
        input.reasons,
        input.scope,
      );
      this.closeCards('opportunity', o.id);
      if (input.action === 'prepare') return this.prepare(result);
      if (result.handling !== 'ARCHIVED') this.makeOpportunityCard(result);
      return result;
    }
    if (action === 'task.prepare') {
      const o = this.require('opportunity', target!);
      requireVersion(o.version, c.expectedVersion);
      return this.prepare(this.store.put('opportunity', feedbackOpportunity(o, 'prepare')));
    }
    if (action === 'artifact.edit') {
      const a = this.require('artifact', target!);
      requireVersion(a.version, c.expectedVersion);
      const input = z
        .object({ text: z.string().min(1).max(30000), missing: z.array(z.string()).max(30) })
        .parse(c.input);
      const t = this.require('task', a.taskId);
      if (t.status === 'CANCELLED' || t.status === 'COMPLETED')
        throw new DomainError('TASK_FINISHED', '这项任务已结束', 409);
      const saved = this.store.put('artifact', { ...a, ...input, status: 'DRAFT' });
      const task = this.store.put('task', { ...t, status: 'NEEDS_REVIEW' });
      this.closeCards('task', t.id);
      this.makeTaskCard(task);
      return saved;
    }
    if (action === 'task.open') {
      const t = this.require('task', target!);
      requireVersion(t.version, c.expectedVersion);
      const job = this.require('job', t.jobId);
      if (job.version !== t.jobVersion || this.profile().version !== t.profileVersion)
        throw new DomainError('VERSION_CONFLICT', '岗位或资料已更新，请重新确认材料', 409);
      if (!t.artifactId || this.require('artifact', t.artifactId).status !== 'CONFIRMED')
        throw new DomainError('MATERIAL_REQUIRED', '请先确认投递材料', 409);
      if (!job.url) throw new DomainError('LINK_REQUIRED', '请补充岗位申请链接');
      const saved = this.store.put('task', transitionTask(t, 'AWAITING_CONFIRMATION'));
      this.closeCards('task', t.id);
      this.makeCard(
        { kind: 'task', id: t.id, version: saved.version },
        'confirmation',
        '确认投递结果',
        '在原站提交后选择“我已提交”。',
        cardOptions.application,
        {},
      );
      return { task: saved, url: job.url };
    }
    if (action === 'application.follow-up') {
      const a = this.require('application', target!);
      requireVersion(a.version, c.expectedVersion);
      const input = followUpInput.parse(c.input);
      const saved = this.store.put('application', {
        ...a,
        status: input.status,
        evidence: input.evidence,
        history: [...a.history, { status: input.status, text: input.evidence, at: now() }],
      });
      this.enqueue(
        { kind: 'application', id: a.id, version: saved.version },
        'prepare-and-apply',
        'application-updated',
        {},
        `application:${a.id}:${saved.version}`,
      );
      return saved;
    }
    if (action === 'offer.create') {
      const a = this.require('application', target!);
      requireVersion(a.version, c.expectedVersion);
      const input = offerInput.parse(c.input);
      const o = this.store.put('offer', {
        ...meta(),
        applicationId: a.id,
        ...input,
        attitude: 'UNRATED',
        decision: 'UNDECIDED',
        reasons: [],
      });
      this.store.put('application', {
        ...a,
        status: 'OFFER',
        history: [...a.history, { status: 'OFFER', text: input.evidence, at: now() }],
      });
      this.makeOfferCard(o);
      this.enqueue(
        { kind: 'offer', id: o.id, version: o.version },
        'prepare-and-apply',
        'offer-updated',
        {},
        `offer:${o.id}:${o.version}`,
      );
      return o;
    }
    if (action === 'interaction.respond') {
      if (this.applicationV2?.isClarification(target!)) return this.applicationV2.respondClarification(target!, c);
      return this.respond(target!, c);
    }
    if (action === 'message.send') {
      const input = messageInput.parse(c.input);
      const s = input.subject ?? { kind: 'conversation', id: 'global', version: 0 };
      const session = this.session(s);
      const m = this.store.put('message', {
        ...meta(),
        sessionId: session.id,
        role: 'user',
        text: input.text,
      });
      return this.enqueue(
        s,
        ['task', 'application', 'offer'].includes(s.kind)
          ? 'prepare-and-apply'
          : 'scan-opportunities',
        'user-message',
        { text: input.text },
        `message:${m.id}`,
      );
    }
    if (action === 'work.retry') {
      const work = this.require('workItem', target!);
      requireVersion(work.version, c.expectedVersion);
      if (work.status !== 'FAILED')
        throw new DomainError('INVALID_TRANSITION', '只有失败工作可以重试', 409);
      const v2Task = work.subject.kind === 'task' && !!this.applicationV2?.isV2(work.subject.id);
      const retryFormBatch = v2Task && work.error === 'VERSION_CONFLICT';
      if (v2Task) this.startPreparation(work.subject.id);
      return this.store.put('workItem', {
        ...work,
        status: 'QUEUED',
        attempts: 0,
        checkpointId: undefined,
        error: undefined,
        leaseUntil: undefined,
        ...(retryFormBatch ? { payload: { ...work.payload, retryFormBatch: true } } : {}),
      });
    }
    if (action === 'work.cancel') {
      const w = this.require('workItem', target!);
      requireVersion(w.version, c.expectedVersion);
      const saved = this.store.put('workItem', {
        ...w,
        status: 'CANCELLED',
        generation: w.generation + 1,
        leaseUntil: undefined,
      });
      for (const card of this.store
        .list('card')
        .filter((x) => x.workItemId === w.id && x.status === 'OPEN'))
        this.store.put('card', { ...card, status: 'CANCELLED' });
      return saved;
    }
    if (action === 'proposal.undo') {
      const p = this.require('proposal', target!);
      requireVersion(p.version, c.expectedVersion);
      const profile = this.profile();
      if (p.status !== 'CONFIRMED' || profile.version !== p.committedVersion)
        throw new DomainError(
          'VERSION_CONFLICT',
          '画像已有后续修改，请检查后再撤销',
          409,
          profile.version,
        );
      const saved = this.store.put('profile', { ...profile, entries: p.previousEntries ?? [] });
      this.store.put('proposal', { ...p, status: 'REVERTED' });
      this.reassess(saved.version);
      return saved;
    }
    if (action === 'feedback.undo') {
      const f = this.require('feedback', target!);
      requireVersion(f.version, c.expectedVersion);
      const result = this.store.put('feedback', { ...f, revoked: true });
      const revoked = this.store.list('evidence').filter((e) => e.subjectId === f.id);
      for (const e of revoked) this.store.put('evidence', { ...e, revoked: true });
      const p = this.profile();
      const entries = p.entries.filter(
        (e) => e.confirmed || !e.evidenceIds.some((id) => revoked.some((r) => r.id === id)),
      );
      if (entries.length !== p.entries.length) {
        const updated = this.store.put('profile', { ...p, entries });
        this.reassess(updated.version);
      }
      return result;
    }
    if (action === 'policy.update') {
      const p = this.store.list('policy')[0]!;
      requireVersion(p.version, c.expectedVersion);
      const input = z
        .object({
          timezone: z.string(),
          quietStart: z.number().int().min(0).max(23),
          quietEnd: z.number().int().min(0).max(23),
          opportunityLimit: z.number().int().min(0).max(20),
          clarificationLimit: z.number().int().min(0).max(20),
          paused: z.boolean(),
        })
        .parse(c.input);
      try {
        new Intl.DateTimeFormat('en', { timeZone: input.timezone });
      } catch {
        throw new DomainError('INVALID_TIMEZONE', '请选择有效时区');
      }
      return this.store.put('policy', { ...p, ...input });
    }
    if (action === 'trigger.update') {
      const rule = this.require('triggerRule', target!);
      requireVersion(rule.version, c.expectedVersion);
      const input = z
        .object({ enabled: z.boolean(), intervalMs: z.number().int().min(60000) })
        .parse(c.input);
      return this.store.put('triggerRule', { ...rule, ...input, nextAt: now() });
    }
    if (action === 'notification.read') {
      const n = this.require('notification', target!);
      return this.store.put('notification', { ...n, seenAt: now() });
    }
    throw new DomainError('UNKNOWN_COMMAND', '未找到这项操作', 404);
  }
  upsertJob(input: {
    title: string;
    company: string;
    text: string;
    url?: string;
    location?: string;
    salary?: string;
    sourceId: string;
    sourceKey: string;
  }) {
    return this.store.transaction(() => {
      const fingerprint = JSON.stringify([
        input.title,
        input.company,
        input.text,
        input.location,
        input.salary,
        input.url,
      ]);
      const existing = this.store
        .list('job')
        .find((j) => j.sourceId === input.sourceId && j.sourceKey === input.sourceKey);
      if (existing?.contentHash === fingerprint) return existing;
      const job = this.store.put('job', {
        ...(existing ?? meta()),
        title: input.title,
        company: input.company,
        text: input.text,
        url: input.url,
        location: input.location
          ? { status: 'known', value: input.location }
          : { status: 'unknown' },
        salary: input.salary ? { status: 'known', value: input.salary } : { status: 'unknown' },
        sourceId: input.sourceId,
        sourceKey: input.sourceKey,
        contentHash: fingerprint,
      });
      for (const t of this.store
        .list('task')
        .filter((t) => t.jobId === job.id && !['COMPLETED', 'CANCELLED'].includes(t.status))) {
        this.store.put('task', { ...t, status: 'NEEDS_REVIEW' });
        this.closeCards('task', t.id);
      }
      if (!this.applyConfirmedExclusions(job))
        this.enqueue(
          { kind: 'job', id: job.id, version: job.version },
          'scan-opportunities',
          'job-changed',
          { manual: input.sourceId === 'manual' },
          `evaluate:${job.id}:${job.version}:${this.profile().version}:v1`,
        );
      return job;
    });
  }
  reassess(version: number) {
    for (const j of this.store.list('job'))
      if (!this.applyConfirmedExclusions(j))
        this.enqueue(
          { kind: 'job', id: j.id, version: j.version },
          'scan-opportunities',
          'profile-changed',
          {},
          `evaluate:${j.id}:${j.version}:${version}:v1`,
        );
  }
  applyConfirmedExclusions(job: Entity<'job'>) {
    const profile = this.profile();
    const assessment = excludedTitle(profile, job);
    if (!assessment) return false;
    const old = this.store.list('opportunity').find((o) => o.jobId === job.id);
    const saved = this.store.put('opportunity', {
      ...(old ?? meta()),
      jobId: job.id,
      jobVersion: job.version,
      profileVersion: profile.version,
      assessment,
      interest: old?.interest ?? 'UNKNOWN',
      handling: old?.handling ?? 'NEW',
    });
    this.closeCards('opportunity', saved.id);
    return true;
  }
  prepare(o: Opportunity) {
    const old = this.store
      .list('task')
      .find(
        (t) =>
          t.jobId === o.jobId &&
          t.jobVersion === o.jobVersion &&
          !['COMPLETED', 'CANCELLED', 'FAILED'].includes(t.status),
      );
    if (old) return old;
    const job = this.require('job', o.jobId);
    if (job.version !== o.jobVersion)
      throw new DomainError('VERSION_CONFLICT', '岗位已更新，请重新评估', 409, job.version);
    let t = this.store.put('task', {
      ...meta(),
      opportunityId: o.id,
      jobId: o.jobId,
      jobVersion: o.jobVersion,
      profileVersion: this.profile().version,
      status: 'QUEUED',
    });
    if (this.applicationV2) {
      this.applicationV2.initialize(t.id);
      t = this.require('task', t.id);
    }
    this.closeCards('opportunity', o.id);
    this.enqueue(
      { kind: 'task', id: t.id, version: t.version },
      'prepare-and-apply',
      'prepare',
      {},
      `prepare:${t.id}`,
    );
    return t;
  }
  validateEvidence(ids: string[]) {
    for (const eid of ids) {
      const e = this.require('evidence', eid);
      if (e.revoked) throw new DomainError('EVIDENCE_REVOKED', '依据已撤销，请重新判断', 409);
    }
  }
  startPreparation(taskId: string) {
    const task = this.require('task', taskId);
    if (!['QUEUED', 'PREPARING', 'NEEDS_REVIEW'].includes(task.status)) return;
    const profileVersion = this.profile().version;
    const jobVersion = this.require('job', task.jobId).version;
    if (task.status === 'PREPARING' && task.profileVersion === profileVersion && task.jobVersion === jobVersion) return;
    this.store.put('task', {
      ...transitionTask(task, 'PREPARING'),
      profileVersion,
      jobVersion,
    });
  }
  makeCard(
    s: Subject,
    kind: Card['kind'],
    title: string,
    explanation: string,
    options: Card['options'],
    payload: Record<string, unknown>,
    workItemId?: string,
  ) {
    const old = this.store
      .list('card')
      .find(
        (c) =>
          c.status === 'OPEN' &&
          c.subject.kind === s.kind &&
          c.subject.id === s.id &&
          c.subject.version === s.version &&
          c.title === title &&
          JSON.stringify(c.payload) === JSON.stringify(payload),
      );
    if (old) return old;
    const session = this.session(s);
    const card = this.store.put('card', {
      ...meta(),
      sessionId: session.id,
      workItemId,
      subject: s,
      kind,
      title,
      explanation,
      options,
      acceptsText: true,
      status: 'OPEN',
      payload,
    });
    this.notify(card);
    return card;
  }
  makeOpportunityCard(o: Opportunity) {
    const j = this.require('job', o.jobId);
    return this.makeCard(
      { kind: 'opportunity', id: o.id, version: o.version },
      'choice',
      `${j.company} · ${j.title}`,
      o.assessment.summary,
      cardOptions.opportunity,
      {},
    );
  }
  makeTaskCard(t: Task) {
    return this.makeCard(
      { kind: 'task', id: t.id, version: t.version },
      'review',
      '检查投递材料',
      '检查草稿与缺失项，确认后可以打开申请页面。',
      cardOptions.task,
      {},
    );
  }
  makeOfferCard(o: Offer) {
    if (o.decision !== 'UNDECIDED') return;
    return this.makeCard(
      { kind: 'offer', id: o.id, version: o.version },
      'choice',
      o.title,
      '评价录用条件；接受或拒绝作为单独决定记录。',
      cardOptions.offer,
      {},
    );
  }
  closeCards(kind: Subject['kind'], id: string, status: Card['status'] = 'STALE') {
    for (const c of this.store
      .list('card')
      .filter((c) => c.subject.kind === kind && c.subject.id === id && c.status === 'OPEN'))
      this.store.put('card', { ...c, status });
    for (const n of this.store
      .list('notification')
      .filter((n) => n.subject.kind === kind && n.subject.id === id && !n.handledAt))
      this.store.put('notification', { ...n, status: 'CANCELLED', handledAt: now() });
  }
  notify(card: Card) {
    const category =
      card.subject.kind === 'opportunity'
        ? 'OPPORTUNITY'
        : card.kind === 'clarification'
          ? 'CLARIFICATION'
          : 'PROGRESS';
    const key = `card:${card.id}`;
    if (this.store.list('notification').some((n) => n.eventKey === key)) return;
    this.store.put('notification', {
      ...meta(),
      eventKey: key,
      category,
      subject: card.subject,
      title: card.title,
      cardId: card.id,
      status: 'PENDING',
      dueAt: now(),
      suppressionKey:
        card.kind === 'clarification' ? String(card.payload.field ?? card.title) : undefined,
    });
  }
  recordFeedback(
    s: Subject,
    action: string,
    text: string,
    reasons: string[],
    feedbackScope: 'SUBJECT' | 'JOB_SEARCH' | 'LONG_TERM',
  ) {
    const f = this.store.put('feedback', {
      ...meta(),
      subject: s,
      interest: action === 'like' ? 'LIKE' : action === 'dislike' ? 'DISLIKE' : 'UNKNOWN',
      handling: action,
      reasons,
      text,
      scope: feedbackScope,
      revoked: false,
    });
    if (
      ['like', 'dislike', 'prepare', 'offer_like', 'offer_dislike', 'offer_mixed'].includes(action)
    )
      this.store.put('evidence', {
        ...meta(),
        source: 'FEEDBACK',
        text: JSON.stringify({ action, reasons, text }),
        subjectId: f.id,
        scope: feedbackScope,
        revoked: false,
      });
    if (feedbackScope !== 'SUBJECT' && text.trim())
      this.enqueue(
        s,
        s.kind === 'offer' ? 'prepare-and-apply' : 'scan-opportunities',
        'preference-feedback',
        { text, scope: feedbackScope },
        `feedback:${f.id}`,
      );
  }
  private respond(cardId: string, c: Command) {
    const card = this.require('card', cardId);
    requireVersion(card.version, c.expectedVersion);
    if (card.status !== 'OPEN') throw new DomainError('CARD_CLOSED', '这张卡片已处理', 409);
    const input = respondInput.parse(c.input);
    const option = input.optionId ? card.options.find((o) => o.id === input.optionId) : undefined;
    if (input.optionId && !option)
      throw new DomainError('INVALID_OPTION', '请选择当前卡片中的选项');
    if (option?.requiresConfirmation && !input.confirmed)
      throw new DomainError('CONFIRMATION_REQUIRED', '请检查并确认这项操作', 409);
    if (card.subject.kind !== 'conversation') {
      const target = this.store.get(card.subject.kind, card.subject.id);
      if (!target || target.version !== card.subject.version)
        throw new DomainError(
          'VERSION_CONFLICT',
          '当前事项已更新，请刷新卡片',
          409,
          target?.version,
        );
    }
    this.store.put('response', {
      ...meta(),
      cardId,
      cardVersion: card.version,
      optionId: input.optionId,
      text: input.text,
      scope: input.scope,
      operationId: c.operationId,
    });
    this.store.put('card', { ...card, status: 'ANSWERED' });
    for (const n of this.store.list('notification').filter((n) => n.cardId === card.id))
      this.store.put('notification', { ...n, handledAt: now(), status: 'CANCELLED' });
    const intent = option?.intent;
    if (
      card.workItemId &&
      intent &&
      ([
        'confirm_material',
        'cancel_task',
        'confirm_applied',
        'confirm_proposal',
        'reject_proposal',
        'confirm_follow_up',
        'dismiss',
      ].includes(intent) ||
        intent.startsWith('offer_'))
    ) {
      const work = this.require('workItem', card.workItemId!);
      if (work.status === 'WAITING_INPUT')
        this.store.put('workItem', { ...work, status: 'SUCCEEDED' });
    }
    if (
      card.subject.kind === 'opportunity' &&
      ['prepare', 'later', 'dislike', 'like'].includes(intent ?? '')
    ) {
      const o = this.require('opportunity', card.subject.id);
      const updated = this.store.put(
        'opportunity',
        feedbackOpportunity(o, intent as 'prepare' | 'later' | 'dislike' | 'like'),
      );
      this.recordFeedback(card.subject, intent!, input.text ?? '', [], input.scope ?? 'SUBJECT');
      this.closeCards('opportunity', o.id);
      if (intent === 'prepare') return this.prepare(updated);
      if (updated.handling === 'ARCHIVED') return updated;
      return this.makeOpportunityCard(updated);
    }
    if (intent === 'confirm_material') {
      const t = this.require('task', card.subject.id);
      const a = this.require('artifact', t.artifactId!);
      const j = this.require('job', t.jobId);
      if (j.version !== t.jobVersion || this.profile().version !== t.profileVersion)
        throw new DomainError('VERSION_CONFLICT', '岗位或资料已更新，请重新生成材料', 409);
      if (a.missing.length) throw new DomainError('MISSING_INPUT', '请先补充材料中的缺失项');
      this.store.put('artifact', { ...a, status: 'CONFIRMED' });
      return this.store.put('task', transitionTask(t, 'READY'));
    }
    if (intent === 'cancel_task') {
      const t = this.require('task', card.subject.id);
      for (const w of this.store
        .list('workItem')
        .filter(
          (w) => w.subject.id === t.id && ['QUEUED', 'RUNNING', 'WAITING_INPUT'].includes(w.status),
        ))
        this.store.put('workItem', { ...w, status: 'CANCELLED', generation: w.generation + 1 });
      this.closeCards('task', t.id, 'CANCELLED');
      return this.store.put('task', transitionTask(t, 'CANCELLED'));
    }
    if (intent === 'confirm_applied') {
      const t = this.require('task', card.subject.id);
      if (t.status !== 'AWAITING_CONFIRMATION')
        throw new DomainError('INVALID_TRANSITION', '请先打开申请页面', 409);
      const a = this.store.put('application', {
        ...meta(),
        taskId: t.id,
        jobId: t.jobId,
        status: 'APPLIED',
        evidence: input.text || '用户确认已在原站提交',
        history: [{ status: 'APPLIED', text: input.text || '用户确认已在原站提交', at: now() }],
      });
      this.store.put('task', transitionTask(t, 'COMPLETED'));
      return a;
    }
    if (intent?.startsWith('offer_')) {
      const o = this.require('offer', card.subject.id);
      const result = this.store.put('offer', {
        ...changeOffer(o, intent as Parameters<typeof changeOffer>[1], input.confirmed),
        reasons: input.text ? [...o.reasons, input.text] : o.reasons,
      });
      if (['offer_like', 'offer_dislike', 'offer_mixed'].includes(intent))
        this.recordFeedback(
          { kind: 'offer', id: result.id, version: result.version },
          intent,
          input.text ?? '',
          [],
          input.scope ?? 'SUBJECT',
        );
      this.closeCards('offer', o.id);
      this.makeOfferCard(result);
      return result;
    }
    if (intent === 'confirm_proposal' || intent === 'reject_proposal') {
      const proposal = this.require('proposal', String(card.payload.proposalId));
      const profile = this.profile();
      if (proposal.status !== 'OPEN')
        throw new DomainError('PROPOSAL_CLOSED', '这项修改已处理', 409);
      requireVersion(profile.version, proposal.profileVersion);
      if (intent === 'reject_proposal')
        return this.store.put('proposal', { ...proposal, status: 'REJECTED' });
      const entries = proposal.entries.map((e) => ({
        ...e,
        confirmed: true,
        confidence: 'confirmed' as const,
      }));
      const saved = this.store.put('profile', {
        ...profile,
        entries: [
          ...profile.entries.filter(
            (old) => !entries.some((e) => e.key === old.key && e.scope === old.scope),
          ),
          ...entries,
        ],
      });
      this.store.put('proposal', {
        ...proposal,
        status: 'CONFIRMED',
        previousEntries: profile.entries,
        committedVersion: saved.version,
      });
      this.reassess(saved.version);
      return saved;
    }
    if (intent === 'confirm_follow_up') {
      const a = this.require('application', card.subject.id);
      const payload = followUpInput.parse(card.payload);
      return this.store.put('application', {
        ...a,
        status: payload.status,
        evidence: payload.evidence,
        history: [...a.history, { status: payload.status, text: payload.evidence, at: now() }],
      });
    }
    if (intent === 'dismiss') {
      if (card.workItemId) {
        const w = this.require('workItem', card.workItemId);
        if (w.status === 'WAITING_INPUT') this.store.put('workItem', { ...w, status: 'SUCCEEDED' });
      }
      return { dismissed: true };
    }
    const text =
      input.text ??
      (intent === 'explain'
        ? '解释这份推荐'
        : intent === 'revise_material'
          ? '帮助我修改材料'
          : (option?.label ?? '继续'));
    const session = this.require('session', card.sessionId);
    this.store.put('message', {
      ...meta(),
      sessionId: session.id,
      role: 'user',
      text: JSON.stringify({ intent, text, scope: input.scope ?? 'SUBJECT' }),
    });
    if (card.workItemId) {
      const w = this.require('workItem', card.workItemId);
      if (w.status === 'WAITING_INPUT')
        return this.store.put('workItem', {
          ...w,
          status: 'QUEUED',
          payload: { ...w.payload, response: { intent, text, scope: input.scope ?? 'SUBJECT' } },
        });
    }
    return this.enqueue(
      card.subject,
      ['task', 'application', 'offer'].includes(card.subject.kind)
        ? 'prepare-and-apply'
        : 'scan-opportunities',
      'interaction-response',
      { text, intent, scope: input.scope ?? 'SUBJECT' },
      `response:${c.operationId}`,
    );
  }
  snapshot() {
    return {
      profile: this.profile(),
      jobs: this.store.list('job'),
      opportunities: this.store.list('opportunity'),
      tasks: this.store.list('task'),
      artifacts: this.store.list('artifact'),
      applications: this.store.list('application'),
      offers: this.store.list('offer'),
      cards: this.store.list('card'),
      responses: this.store.list('response'),
      sessions: this.store.list('session'),
      messages: this.store.list('message'),
      workItems: this.store.list('workItem'),
      runs: this.store.list('run'),
      notifications: this.store.list('notification'),
      policy: this.store.list('policy')[0]!,
      triggers: this.store.list('triggerRule'),
      sources: this.store.list('source'),
      proposals: this.store.list('proposal'),
      usage: this.store.list('usage'),
    };
  }
}
