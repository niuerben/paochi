import { toolSpecs, type ToolName } from '../../../contracts/src/tools/index.js';
import type { WorkItem } from '../../../contracts/src/domain/runtime.js';
import type { CareerService } from './career.js';
import { meta, cardOptions } from './career.js';
import { DomainError, requireVersion } from '../../../domain/src/common.js';
export class AgentToolService {
  constructor(private service: CareerService) {}
  private relatedJob(w: WorkItem) {
    if (w.subject.kind === 'job') return w.subject.id;
    if (w.subject.kind === 'opportunity')
      return this.service.require('opportunity', w.subject.id).jobId;
    if (w.subject.kind === 'task') return this.service.require('task', w.subject.id).jobId;
    if (w.subject.kind === 'application')
      return this.service.require('application', w.subject.id).jobId;
    if (w.subject.kind === 'offer') {
      const o = this.service.require('offer', w.subject.id);
      return this.service.require('application', o.applicationId).jobId;
    }
    return undefined;
  }
  execute(w: WorkItem, key: ToolName, input: unknown): unknown {
    const s = this.service,
      store = s.store;
    if (key === 'get_profile')
      return {
        profile: s.profile(),
        evidence: store
          .list('evidence')
          .filter((e) => !e.revoked)
          .slice(-30),
      };
    if (key === 'get_job') {
      const i = toolSpecs.get_job.input.parse(input);
      if (i.jobId !== this.relatedJob(w))
        throw new DomainError('SUBJECT_MISMATCH', '请读取当前工作关联的岗位');
      return s.require('job', i.jobId);
    }
    if (key === 'list_evidence') {
      const i = toolSpecs.list_evidence.input.parse(input);
      return store
        .list('evidence')
        .filter(
          (e) =>
            !e.revoked &&
            (!i.subjectId || e.subjectId === i.subjectId || e.source === 'PROFILE_TEXT'),
        )
        .slice(-i.limit);
    }
    if (key === 'get_application_context') {
      const i = toolSpecs.get_application_context.input.parse(input);
      if (i.id !== w.subject.id) throw new DomainError('SUBJECT_MISMATCH', '请读取当前任务');
      let a =
        w.subject.kind === 'application'
          ? s.require('application', i.id)
          : w.subject.kind === 'offer'
            ? s.require('application', s.require('offer', i.id).applicationId)
            : null;
      const t =
        w.subject.kind === 'task'
          ? s.require('task', i.id)
          : a
            ? s.require('task', a.taskId)
            : null;
      a = a ?? (t ? (store.list('application').find((a) => a.taskId === t.id) ?? null) : null);
      return {
        task: t,
        application: a,
        artifacts: t ? store.list('artifact').filter((x) => x.taskId === t.id) : [],
        offers: a ? store.list('offer').filter((o) => o.applicationId === a.id) : [],
      };
    }
    if (key === 'save_assessment') {
      const i = toolSpecs.save_assessment.input.parse(input);
      if (i.jobId !== this.relatedJob(w))
        throw new DomainError('SUBJECT_MISMATCH', '判断应关联当前岗位');
      requireVersion(s.require('job', i.jobId).version, i.jobVersion);
      requireVersion(s.profile().version, i.profileVersion);
      s.validateEvidence(i.assessment.evidenceIds);
      if (s.applyConfirmedExclusions(s.require('job', i.jobId))) {
        const excluded = store.list('opportunity').find((o) => o.jobId === i.jobId)!;
        return { id: excluded.id, version: excluded.version };
      }
      const old = store.list('opportunity').find((o) => o.jobId === i.jobId);
      const o = store.put('opportunity', {
        ...(old ?? meta()),
        ...i,
        interest: old?.interest ?? 'UNKNOWN',
        handling: old?.handling ?? 'NEW',
      });
      s.closeCards('opportunity', o.id);
      if (o.handling !== 'ARCHIVED') s.makeOpportunityCard(o);
      return { id: o.id, version: o.version };
    }
    if (key === 'save_draft') {
      const i = toolSpecs.save_draft.input.parse(input);
      if (w.subject.kind !== 'task' || i.taskId !== w.subject.id)
        throw new DomainError('SUBJECT_MISMATCH', '材料应关联当前任务');
      const t = s.require('task', i.taskId);
      requireVersion(t.version, i.taskVersion);
      requireVersion(s.profile().version, t.profileVersion);
      requireVersion(s.require('job', t.jobId).version, t.jobVersion);
      if (['CANCELLED', 'COMPLETED'].includes(t.status))
        throw new DomainError('TASK_FINISHED', '任务已结束', 409);
      s.validateEvidence(i.evidenceIds);
      if (!i.evidenceIds.length)
        throw new DomainError('EVIDENCE_REQUIRED', '材料需要引用职业资料依据');
      const a = store.put('artifact', {
        ...meta(),
        taskId: t.id,
        text: i.text,
        evidenceIds: i.evidenceIds,
        missing: i.missing,
        status: 'DRAFT',
      });
      const task = store.put('task', {
        ...t,
        artifactId: a.id,
        status: 'NEEDS_REVIEW',
        jobVersion: s.require('job', t.jobId).version,
        profileVersion: s.profile().version,
      });
      s.closeCards('task', t.id);
      s.makeTaskCard(task);
      return { id: a.id, version: a.version };
    }
    if (key === 'propose_profile_change') {
      const i = toolSpecs.propose_profile_change.input.parse(input);
      requireVersion(s.profile().version, i.profileVersion);
      for (const entry of i.entries) s.validateEvidence(entry.evidenceIds);
      const proposal = store.put('proposal', { ...meta(), ...i, status: 'OPEN' });
      const p = s.profile();
      const card = s.makeCard(
        { kind: 'profile', id: p.id, version: p.version },
        'confirmation',
        '确认画像修改',
        i.reason,
        cardOptions.proposal,
        { proposalId: proposal.id },
        w.id,
      );
      return {
        proposal: { id: proposal.id, version: proposal.version },
        card: { id: card.id, version: card.version },
      };
    }
    if (key === 'present_interaction') {
      const i = toolSpecs.present_interaction.input.parse(input);
      if (i.subject.id !== w.subject.id || i.subject.kind !== w.subject.kind)
        throw new DomainError('SUBJECT_MISMATCH', '卡片应关联当前工作');
      if (i.subject.kind !== 'conversation')
        requireVersion(s.require(i.subject.kind, i.subject.id).version, i.subject.version);
      if (i.kind === 'offer' && i.subject.kind !== 'offer')
        throw new DomainError('INVALID_CARD', 'Offer 选项需要录用对象');
      const card = s.makeCard(
        i.subject,
        i.kind === 'offer' ? 'choice' : 'clarification',
        i.title,
        i.explanation,
        i.kind === 'offer' ? cardOptions.offer : cardOptions.clarification,
        { field: i.field },
        w.id,
      );
      return { id: card.id, version: card.version };
    }
    if (key === 'save_follow_up') {
      const i = toolSpecs.save_follow_up.input.parse(input);
      if (w.subject.kind !== 'application' || w.subject.id !== i.applicationId)
        throw new DomainError('SUBJECT_MISMATCH', '进展应关联当前申请');
      const a = s.require('application', i.applicationId);
      requireVersion(a.version, i.applicationVersion);
      const card = s.makeCard(
        { kind: 'application', id: a.id, version: a.version },
        'confirmation',
        '确认申请进展',
        i.evidence,
        [
          {
            id: 'confirm_follow_up',
            label: '确认进展',
            intent: 'confirm_follow_up',
            requiresConfirmation: true,
          },
          { id: 'dismiss', label: '稍后', intent: 'dismiss', requiresConfirmation: false },
        ],
        { status: i.status, evidence: i.evidence },
        w.id,
      );
      return { id: card.id, version: card.version };
    }
    throw new DomainError('UNKNOWN_TOOL', '未找到工具');
  }
}
