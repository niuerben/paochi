import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { meta, now, type CareerService } from './career.js';
import type {
  BrowserPort,
  BrowserObservation,
  BrowserBinding,
  BrowserFile,
} from '../ports/browser.js';
import type {
  ApplicationRepository,
  ResumeRenderer,
  Review,
  Attempt,
  SubmissionResult,
  RevalidationReceipt,
} from '../ports/application-v2.js';
import {
  structuredArtifactSchema,
  formFieldDefinitionSchema,
  formFieldSchema,
  formFieldsProposalSchema,
  readyMaterialSchema,
  resumeExportOutput,
  type StructuredArtifact,
} from '../../../contracts/src/materials/index.js';
import {
  observedApplicationFormSchema,
  observedApplicationReviewSchema,
  submissionRevalidationSchema,
  submissionAuthorizationSchema,
  applicationFillResultSchema,
} from '../../../contracts/src/application-form/index.js';
import {
  submissionReviewCardSchema,
  submissionAuthorizationInteractionSchema,
} from '../../../contracts/src/interaction/application-form.js';
import { respondInput } from '../../../contracts/src/interaction/index.js';
import { materialToolSpecs } from '../../../contracts/src/tools/materials.js';
import { toolSpecs } from '../../../contracts/src/tools/index.js';
import { browserApplicationToolSpecs } from '../../../contracts/src/tools/application-form.js';
import { materialApiContracts } from '../../../contracts/src/api/materials.js';
import { applicationUrlSchema } from '../../../contracts/src/sources/index.js';
import type { WorkItem } from '../../../contracts/src/domain/runtime.js';
import type { Command } from '../../../contracts/src/common/index.js';
import { DomainError, requireVersion } from '../../../domain/src/common.js';
import { transitionTask } from '../../../domain/src/preparation/index.js';
import { verificationRequestSchema, manualSubmissionSchema } from '../../../contracts/src/application-form/verification.js';
import {
  applicationReviewPolicy,
  applicationRevalidationReceiptSchema,
  renewedSubmissionRevalidationSchema,
} from '../../../contracts/src/application-form/revalidation.js';

const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const version = (a: StructuredArtifact) => ({
  artifactId: a.id,
  artifactVersion: a.version,
  resumeVersion: a.resumeVersion,
});
function failure(code: string, message = code): never {
  throw new DomainError(code, message, 409);
}
export const applicationV2ToolSpecs = { ...materialToolSpecs, ...browserApplicationToolSpecs };
export type ApplicationV2ToolName = keyof typeof applicationV2ToolSpecs;
const validate = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) failure(parsed.error.issues[0].message);
  return parsed.data;
};

export class ApplicationV2Service {
  private executor = randomUUID();
  private verificationRequests = new Set<string>();
  constructor(
    readonly career: CareerService,
    readonly repository: ApplicationRepository,
    private browser: BrowserPort,
    private renderer: ResumeRenderer,
    private hosts = ['boards.greenhouse.io', 'job-boards.greenhouse.io'],
    private expiredAuthorization: 'STRICT' | 'REVALIDATE_UNCHANGED' = 'STRICT',
  ) {
    career.applicationV2 = this;
  }
  initialize(taskId: string) {
    const existing = this.material(taskId, false);
    if (existing) return existing;
    const task = this.career.require('task', taskId);
    if (task.artifactId) failure('RELATION_CONFLICT', '旧材料不自动迁移，请创建新的 v2 任务');
    const material = structuredArtifactSchema.parse({
      ...meta(),
      formatVersion: 2,
      taskId,
      resumeText: '',
      resumeVersion: 1,
      resumeStatus: 'DRAFT',
      resumeEvidenceIds: [],
      resumeMissing: [],
      formFields: [],
    });
    this.repository.save('material', material);
    this.career.store.put('task', { ...task, artifactId: material.id });
    return material;
  }
  isV2(taskId: string) {
    return !!this.material(taskId, false);
  }
  material(taskId: string, required = true) {
    const material = this.repository.list('material').find((a) => a.taskId === taskId);
    if (!material && required) failure('NOT_FOUND', '找不到 v2 材料');
    return material;
  }
  private artifact(id: string) {
    const a = this.repository.get('material', id);
    if (!a) failure('NOT_FOUND');
    return a;
  }
  private task(taskId: string) {
    const task = this.career.require('task', taskId);
    if (['CANCELLED', 'COMPLETED', 'FAILED'].includes(task.status))
      failure('RELATION_CONFLICT', '任务已结束');
    if (task.jobVersion !== this.career.require('job', task.jobId).version)
      failure('VERSION_CONFLICT', '岗位已变化');
    return task;
  }
  private context(input: {
    taskId: string;
    taskVersion: number;
    artifactId: string;
    artifactVersion: number;
  }) {
    const t = this.task(input.taskId);
    requireVersion(t.version, input.taskVersion);
    const a = this.artifact(input.artifactId);
    if (a.taskId !== t.id) failure('SUBJECT_MISMATCH');
    requireVersion(a.version, input.artifactVersion);
    return a;
  }
  private evidence(ids: string[], taskId: string, fieldId?: string, fact = false) {
    if (!ids.length) failure('MATERIAL_MISSING_INPUT', '内容必须有有效依据');
    for (const id of ids) {
      const e = this.career.require('evidence', id);
      if (e.revoked) failure('EVIDENCE_REVOKED');
      if (!['USER', 'PROFILE_TEXT'].includes(e.source)) failure('EVIDENCE_SOURCE_NOT_ALLOWED');
      if (e.scope === 'SUBJECT' && e.subjectId !== taskId && e.subjectId !== fieldId)
        failure('EVIDENCE_SCOPE_MISMATCH');
      if (
        fact &&
        e.source === 'USER' &&
        e.subjectId !== fieldId &&
        !this.career
          .profile()
          .entries.some(
            (p) =>
              p.confirmed && ['fact', 'capability'].includes(p.kind) && p.evidenceIds.includes(id),
          )
      )
        failure('EVIDENCE_SOURCE_NOT_ALLOWED', '事实必须有已确认画像或该字段的用户输入');
    }
  }
  private responses(ids: string[], taskId: string, fieldId?: string) {
    for (const id of ids) {
      const response = this.career.require('response', id);
      const card = this.career.store.get('card', response.cardId);
      if (
        !card ||
        card.subject.kind !== 'task' ||
        card.subject.id !== taskId ||
        (fieldId && card.payload.fieldId !== fieldId) ||
        response.cardVersion !== card.version - 1
      )
        failure('MATERIAL_RESPONSE_MISMATCH');
    }
  }
  private invalidate(taskId: string) {
    for (const c of this.repository
      .list('card')
      .filter((c) => c.subject.id === taskId && c.status === 'OPEN'))
      this.repository.save('card', {
        ...c,
        status: 'STALE',
        version: c.version + 1,
        updatedAt: now(),
      });
    let t = this.task(taskId);
    if (t.status === 'QUEUED') t = this.career.store.put('task', transitionTask(t, 'PREPARING'));
    if (t.status !== 'NEEDS_REVIEW')
      this.career.store.put('task', transitionTask(t, 'NEEDS_REVIEW'));
  }
  private saveMaterial(a: StructuredArtifact) {
    const saved = structuredArtifactSchema.parse({
      ...a,
      version: a.version + 1,
      updatedAt: now(),
    });
    this.repository.save('material', saved);
    this.invalidate(saved.taskId);
    return saved;
  }
  private latest(binding: BrowserBinding) {
    const t = this.task(binding.taskId);
    if (t.jobId !== binding.jobId) failure('SUBJECT_MISMATCH');
    const o = this.repository
      .list('observation')
      .filter((o) => o.binding.browserSessionId === binding.browserSessionId)
      .at(-1);
    const current = this.repository
      .list('observation')
      .filter((o) => o.binding.taskId === binding.taskId)
      .at(-1);
    if (current?.binding.browserSessionId !== binding.browserSessionId)
      failure('FORM_REFERENCE_STALE');
    if (!o || !same(o.binding, binding)) failure('FORM_REFERENCE_STALE');
    return o;
  }
  private materialBinding(input: {
    binding: BrowserBinding;
    material: ReturnType<typeof version>;
    formSnapshotId: string;
  }) {
    const a = this.artifact(input.material.artifactId);
    if (a.taskId !== input.binding.taskId || !same(version(a), input.material))
      failure('APPLICATION_REVIEW_STALE');
    const o = this.latest(input.binding);
    if (o.id !== input.formSnapshotId) failure('FORM_REFERENCE_STALE');
    return { a, o };
  }
  private observed(o: BrowserObservation) {
    const a = this.material(o.binding.taskId)!;
    return observedApplicationFormSchema.parse({
      ...o,
      fields: o.controls
        .filter((c) => c.type !== 'FILE')
        .map((c) => {
          const f = a.formFields.find((f) => f.id === c.id);
          return f && this.matchesDefinition(c, f)
            ? {
                id: c.id,
                fieldRef: c.fieldRef,
                label: c.label,
                required: c.required,
                category: f.category,
                type: f.type,
                choices: c.choices,
                maxLength: f.maxLength,
                numeric: f.numeric,
              }
            : {
                id: c.id,
                fieldRef: c.fieldRef,
                label: c.label || c.controlType,
                required: c.required,
                type: 'UNSUPPORTED',
                controlType: c.type === 'UNSUPPORTED' ? c.controlType : `UNMAPPED:${c.type}`,
              };
        }),
      attachments: o.controls
        .filter((c) => c.type === 'FILE')
        .map((c) => ({
          id: c.id,
          fieldRef: c.fieldRef,
          label: c.label || '附件',
          required: c.required,
          acceptedMimeTypes: c.accept,
          maxBytes: c.maxBytes,
        })),
    });
  }
  private matchesDefinition(
    c: BrowserObservation['controls'][number],
    f: z.infer<typeof formFieldSchema> | z.infer<typeof formFieldsProposalSchema>['fields'][number],
  ) {
    return (
      c.id === f.id &&
      c.label === f.label &&
      c.required === f.required &&
      c.type === f.type &&
      same(c.choices, f.choices) &&
      same(c.numeric, f.numeric) &&
      (c.maxLength === undefined || f.maxLength === Math.min(c.maxLength, 10000))
    );
  }
  private persist(o: BrowserObservation) {
    this.repository.save('observation', o);
  }
  async execute(
    w: WorkItem,
    name: ApplicationV2ToolName,
    raw: unknown,
    signal: AbortSignal,
    guard = () => {},
  ): Promise<unknown> {
    signal.throwIfAborted();
    guard();
    const input = applicationV2ToolSpecs[name].input.parse(raw);
    const taskId = 'taskId' in input ? input.taskId : input.binding.taskId;
    if (w.subject.kind !== 'task' || w.subject.id !== taskId || !this.isV2(taskId))
      failure('SUBJECT_MISMATCH');
    if (name in materialToolSpecs)
      return this.repository.transaction(() => {
        guard();
        const retryFormBatch =
          name === 'get_form_field_batch' &&
          this.career.store.get('workItem', w.id)?.payload.retryFormBatch === true;
        const result = this.materialTool(
          name as keyof typeof materialToolSpecs,
          input,
          retryFormBatch,
        );
        if (retryFormBatch) {
          const current = this.career.require('workItem', w.id);
          this.career.store.put('workItem', {
            ...current,
            payload: { ...current.payload, retryFormBatch: false },
          });
        }
        return result;
      });
    if (name === 'open_application_form') {
      const v = browserApplicationToolSpecs.open_application_form.input.parse(input);
      const t = this.task(v.taskId);
      if (t.jobId !== v.jobId) failure('SUBJECT_MISMATCH');
      const job = this.career.require('job', t.jobId);
      if (!job.url) failure('NOT_FOUND', '岗位没有申请链接');
      const url = applicationUrlSchema.parse(job.url);
      if (!this.hosts.includes(new URL(url).hostname))
        failure('BROWSER_TARGET_REJECTED', '申请域未配置');
      const o = await this.browser.open(
        { taskId, jobId: job.id, pageUrl: url, allowedHosts: this.hosts },
        signal,
      );
      guard();
      this.persist(o);
      return this.observed(o);
    }
    if (name === 'read_application_form') {
      const v = browserApplicationToolSpecs.read_application_form.input.parse(input);
      this.latest(v.binding);
      const o = await this.browser.observe(v.binding, signal);
      guard();
      this.persist(o);
      return this.observed(o);
    }
    if (name === 'fill_application_form') {
      const v = browserApplicationToolSpecs.fill_application_form.input.parse(input);
      const { a, o } = this.materialBinding(v);
      const protectedResults: import('../ports/browser.js').BrowserItemResult[] = [];
      const owned = (ref: string) =>
        this.repository
          .list('write')
          .filter(
            (r) => r.binding.browserSessionId === v.binding.browserSessionId && r.fieldRef === ref,
          )
          .at(-1);
      const fields = v.fields.flatMap((item) => {
        const f = a.formFields.find((f) => f.id === item.fieldId);
        const c = o.controls.find((c) => c.id === item.fieldId && c.fieldRef === item.fieldRef);
        if (
          !f ||
          !c ||
          !this.matchesDefinition(c, f) ||
          f.version !== item.fieldVersion ||
          f.answer !== item.answer ||
          !same([...f.evidenceIds].sort(), [...item.evidenceIds].sort())
        )
          failure('APPLICATION_REVIEW_STALE');
        this.evidence(f.evidenceIds, taskId, f.id, f.category === 'FACT');
        if (f.status === 'MISSING') failure('MATERIAL_MISSING_INPUT');
        const previous = owned(c.fieldRef);
        if (c.value !== f.answer && c.value && c.value !== previous?.value) {
          protectedResults.push({
            fieldRef: c.fieldRef,
            status: 'NEEDS_USER',
            code: 'FORM_REFERENCE_STALE',
            message: '页面已有用户输入，请核对后更新材料或清空控件',
          });
          return [];
        }
        return [{ fieldRef: c.fieldRef, expectedValue: c.value, answer: f.answer }];
      });
      for (const item of v.attachments) {
        const c = o.controls.find(
          (c) => c.id === item.attachmentId && c.fieldRef === item.fieldRef && c.type === 'FILE',
        );
        if (!c) failure('FORM_REFERENCE_STALE');
        this.resolveFile(item.file, signal);
        if (
          !same(version(a), {
            artifactId: item.file.artifactId,
            artifactVersion: item.file.artifactVersion,
            resumeVersion: item.file.resumeVersion,
          })
        )
          failure('APPLICATION_REVIEW_STALE');
      }
      let current = o;
      const results: import('../ports/browser.js').BrowserItemResult[] = [...protectedResults];
      if (fields.length) {
        const r = await this.browser.fill(
          { binding: current.binding, formSnapshotId: current.id, fields },
          signal,
        );
        guard();
        this.materialBinding(v);
        current = r.observation;
        results.push(...r.results);
      }
      if (v.attachments.length) {
        const attachments = v.attachments.flatMap((item) => {
          const c = o.controls.find((c) => c.id === item.attachmentId)!;
          if (c.files.length && !same(c.files, owned(c.fieldRef)?.files)) {
            results.push({
              fieldRef: c.fieldRef,
              status: 'NEEDS_USER',
              code: 'FORM_REFERENCE_STALE',
              message: '附件已由用户修改，请核对后处理',
            });
            return [];
          }
          return [{ fieldRef: item.fieldRef, expectedFiles: c.files, file: item.file }];
        });
        const r = await this.browser.upload(
          { binding: current.binding, formSnapshotId: current.id, attachments },
          signal,
        );
        guard();
        if (!same(version(this.artifact(a.id)), version(a))) failure('APPLICATION_REVIEW_STALE');
        current = r.observation;
        results.push(...r.results);
      }
      this.persist(current);
      for (const result of results) {
        if (result.status === 'FILLED')
          this.repository.save('write', {
            id: randomUUID(),
            binding: current.binding,
            fieldRef: result.fieldRef,
            value: result.readback,
          });
        if (result.status === 'UPLOADED')
          this.repository.save('write', {
            id: randomUUID(),
            binding: current.binding,
            fieldRef: result.fieldRef,
            files: [result.observedFile],
          });
      }
      return applicationFillResultSchema.parse({
        binding: current.binding,
        formSnapshotId: current.id,
        fields: v.fields.map((f) => {
          const r = results.find((r) => r.fieldRef === f.fieldRef)!;
          return { fieldId: f.fieldId, ...r };
        }),
        attachments: v.attachments.map((f) => {
          const r = results.find((r) => r.fieldRef === f.fieldRef)!;
          return {
            attachmentId: f.attachmentId,
            ...r,
            ...(r.status === 'UPLOADED' ? { observedFileName: r.observedFile.name } : {}),
          };
        }),
      });
    }
    if (name === 'review_application_form') {
      const v = browserApplicationToolSpecs.review_application_form.input.parse(input);
      const { a } = this.materialBinding(v);
      const review = await this.review(v.binding, a, signal, guard);
      if (review.status === 'READY') this.makeCard(w, review);
      return review;
    }
    if (name === 'submit_application_form')
      return this.submit(
        browserApplicationToolSpecs.submit_application_form.input.parse(input),
        signal,
        guard,
      );
    const v = browserApplicationToolSpecs.verify_application_submission.input.parse(input);
    const attempt = this.repository.attempt(v.operationId);
    if (!attempt || !same(attempt.binding, v.binding)) failure('SUBJECT_MISMATCH');
    return this.verify(attempt, signal, guard);
  }
  private materialTool(name: keyof typeof materialToolSpecs, input: unknown, retryFormBatch = false) {
    if (name === 'get_form_field_batch') return this.getFormFieldBatch(materialToolSpecs.get_form_field_batch.input.parse(input), retryFormBatch);
    if (name === 'define_form_fields_batch') return this.defineFormFieldsBatch(materialToolSpecs.define_form_fields_batch.input.parse(input));
    if (name === 'get_form_field_choices') return this.getFormFieldChoices(materialToolSpecs.get_form_field_choices.input.parse(input));
    if (name === 'save_form_answers_batch') return this.saveFormAnswersBatch(materialToolSpecs.save_form_answers_batch.input.parse(input));
    if (name === 'get_material_context')
      return this.material(materialToolSpecs.get_material_context.input.parse(input).taskId)!;
    if (name === 'define_form_fields') {
      const v = materialToolSpecs.define_form_fields.input.parse(input);
      const a = this.context(v);
      const proposal = formFieldsProposalSchema.parse({ ...meta(), ...v, status: 'OPEN' });
      if (v.formSnapshotId) {
        const o = this.repository
          .list('observation')
          .filter((o) => o.id === v.formSnapshotId && o.binding.taskId === v.taskId)
          .at(-1);
        const current = this.repository
          .list('observation')
          .filter((o) => o.binding.taskId === v.taskId)
          .at(-1);
        if (
          !o ||
          o.access !== 'AVAILABLE' ||
          !current ||
          current.id !== o.id ||
          current.binding.browserSessionId !== o.binding.browserSessionId
        )
          failure('FORM_REFERENCE_STALE');
        const controls = o.controls.filter((c) => ['TEXT', 'URL', 'CHOICE'].includes(c.type));
        if (
          controls.length !== v.fields.length ||
          !controls.every((c) => v.fields.some((f) => this.matchesDefinition(c, f)))
        )
          failure('FORM_REFERENCE_STALE', '字段必须完整对应实际网页');
        this.applyFields(a, proposal.fields);
        proposal.status = 'CONFIRMED';
      } else {
        const m = this.career.require('message', v.sourceMessageId!);
        const session = this.career.require('session', m.sessionId);
        if (m.role !== 'user' || session.subject.kind !== 'task' || session.subject.id !== a.taskId)
          failure('SUBJECT_MISMATCH');
      }
      this.repository.save('proposal', proposal);
      return proposal;
    }
    if (name === 'save_form_answers') {
      const v = materialToolSpecs.save_form_answers.input.parse(input);
      const a = this.context(v);
      for (const item of v.answers) {
        const f = a.formFields.find((f) => f.id === item.fieldId);
        if (!f) failure('MATERIAL_FIELD_NOT_FOUND');
        if (f.version !== item.fieldVersion) failure('MATERIAL_FIELD_CONFLICT');
        if (item.answer) this.evidence(item.evidenceIds, a.taskId, f.id, f.category === 'FACT');
        this.responses(item.responseIds, a.taskId, f.id);
        Object.assign(
          f,
          formFieldSchema.parse({
            ...f,
            ...item,
            version: f.version + 1,
            status: !item.answer || item.missingReasons.length ? 'MISSING' : 'DRAFT',
          }),
        );
      }
      return this.saveMaterial(a);
    }
    const v = materialToolSpecs.save_resume_draft.input.parse(input);
    const a = this.context(v);
    requireVersion(a.resumeVersion, v.resumeVersion);
    this.evidence(v.evidenceIds, a.taskId, a.id, true);
    this.responses(v.responseIds, a.taskId, a.id);
    for (const m of a.resumeMissing.filter((m) => !v.missing.some((n) => n.id === m.id))) {
      const resolution = v.resolvedMissing.find((r) => r.missingId === m.id);
      if (!resolution) failure('MATERIAL_MISSING_INPUT');
      this.evidence(resolution.evidenceIds, a.taskId, a.id, true);
      this.responses(resolution.responseIds, a.taskId, a.id);
    }
    return this.saveMaterial({
      ...a,
      resumeText: v.resumeText,
      resumeEvidenceIds: v.evidenceIds,
      resumeMissing: v.missing,
      resumeVersion: a.resumeVersion + 1,
      resumeStatus: 'DRAFT',
    });
  }
  private getFormFieldBatch(v: z.infer<typeof materialToolSpecs.get_form_field_batch.input>, retryFormBatch = false) {
    const a = this.context(v);
    const current = this.repository.list('observation').filter(o => o.binding.taskId === v.taskId).at(-1);
    if (!current || current.id !== v.formSnapshotId || current.access !== 'AVAILABLE') failure('FORM_REFERENCE_STALE');
    const controls = current.controls.filter(c => ['TEXT', 'URL', 'CHOICE'].includes(c.type));
    if (!controls.length || controls.length > 100) failure('FORM_FIELD_UNSUPPORTED');
    const active = this.repository.list('formBatch').filter(b => b.taskId === v.taskId && b.formSnapshotId === current.id && b.status === 'OPEN').at(-1);
    if (active && active.phase !== v.phase) failure('FORM_REFERENCE_STALE', '先完成当前阶段的批次');
    if (v.phase === 'ANSWERS' && (controls.length !== a.formFields.length ||
      !controls.every(c => a.formFields.some(f => this.matchesDefinition(c, f))))) failure('FORM_REFERENCE_STALE', '先完成全部字段映射');
    let batch = this.repository.list('formBatch').filter(b => b.taskId === v.taskId && b.phase === v.phase &&
      b.formSnapshotId === current.id && b.browserSessionId === current.binding.browserSessionId).at(-1);
    if (batch && !same(batch.fieldIds, controls.map(c => c.id))) failure('FORM_REFERENCE_STALE');
    if (batch && (batch.taskVersion !== v.taskVersion || batch.artifactVersion !== a.version || batch.artifactId !== a.id)) {
      if (!retryFormBatch) failure('VERSION_CONFLICT');
      batch = undefined;
    }
    if (batch?.status === 'FAILED') failure('MODEL_BATCH_FAILED', '当前批次恢复次数已耗尽');
    if (!batch) batch = { ...meta(), taskId: v.taskId, taskVersion: v.taskVersion, artifactId: a.id, artifactVersion: a.version,
      formSnapshotId: current.id, browserSessionId: current.binding.browserSessionId, phase: v.phase,
      fieldIds: controls.map(c => c.id), cursor: 0, size: 8, activeIds: [], definitions: [], retries: 0,
      maxOutputTokens: 8192, receipts: [], status: 'OPEN' };
    const fields = [];
    for (const c of controls.slice(batch.cursor, batch.cursor + batch.size)) {
      const saved = a.formFields.find(f => f.id === c.id);
      const field = { id: c.id, label: c.label, type: c.type as 'TEXT' | 'URL' | 'CHOICE', required: c.required,
        choices: c.choices.length <= 20 ? c.choices : [], choiceCount: c.choices.length,
        ...(c.maxLength === undefined ? {} : { maxLength: c.maxLength }), ...(c.numeric ? { numeric: c.numeric } : {}),
        ...(v.phase === 'ANSWERS' && saved ? { category: saved.category, fieldVersion: saved.version, answer: saved.answer } : {}) };
      if (fields.length && Buffer.byteLength(JSON.stringify([...fields, field]), 'utf8') > 4096) break;
      fields.push(field);
    }
    batch.activeIds = fields.map(f => f.id);
    this.repository.save('formBatch', batch);
    return { batchId: batch.id, phase: batch.phase, status: batch.status, taskVersion: batch.taskVersion,
      artifactId: a.id, artifactVersion: a.version, formSnapshotId: current.id,
      cursor: batch.cursor, processed: batch.cursor, total: batch.fieldIds.length, next: batch.status === 'OPEN', fields };
  }
  private defineFormFieldsBatch(v: z.infer<typeof materialToolSpecs.define_form_fields_batch.input>) {
    const batch = this.repository.get('formBatch', v.batchId);
    if (!batch || batch.taskId !== v.taskId || batch.artifactId !== v.artifactId || batch.phase !== 'DEFINE') failure('SUBJECT_MISMATCH');
    this.task(v.taskId);
    const current = this.repository.list('observation').filter(o => o.binding.taskId === v.taskId).at(-1);
    if (!current || current.id !== batch.formSnapshotId || current.access !== 'AVAILABLE' || current.binding.browserSessionId !== batch.browserSessionId) failure('FORM_REFERENCE_STALE');
    const digest = createHash('sha256').update(canonical(v.fields)).digest('hex');
    const receipt = batch.receipts.find(r => r.cursor === v.cursor);
    if (receipt) { if (receipt.digest !== digest) failure('TOOL_CONFLICT'); return receipt.result; }
    const a = this.context(v);
    if (batch.status !== 'OPEN' || batch.cursor !== v.cursor || batch.artifactVersion !== a.version || batch.taskVersion !== v.taskVersion ||
      !same(batch.activeIds, v.fields.map(f => f.id))) failure('FORM_REFERENCE_STALE');
    for (const f of v.fields) {
      const c = current.controls.find(c => c.id === f.id)!;
      batch.definitions.push(formFieldDefinitionSchema.parse({ id: c.id, label: c.label, type: c.type, required: c.required,
        category: f.category, choices: c.choices, ...(c.maxLength === undefined ? {} : { maxLength: c.maxLength }), ...(c.numeric ? { numeric: c.numeric } : {}) }));
    }
    batch.cursor += v.fields.length; batch.activeIds = []; batch.retries = 0; batch.maxOutputTokens = 8192;
    if (batch.cursor === batch.fieldIds.length) {
      const controls = current.controls.filter(c => ['TEXT', 'URL', 'CHOICE'].includes(c.type));
      if (!same(batch.fieldIds, controls.map(c => c.id)) || controls.length !== batch.definitions.length ||
        !controls.every(c => batch.definitions.some(f => this.matchesDefinition(c, f)))) failure('FORM_REFERENCE_STALE');
      const saved = this.applyFields(a, batch.definitions);
      batch.artifactVersion = saved.version; batch.status = 'FINISHED';
      batch.taskVersion = this.task(v.taskId).version;
    }
    const result = { batchId: batch.id, phase: batch.phase, status: batch.status, artifactVersion: batch.artifactVersion,
      cursor: batch.cursor, processed: v.fields.length, total: batch.fieldIds.length, next: batch.status === 'OPEN' };
    batch.receipts.push({ cursor: v.cursor, digest, result }); this.repository.save('formBatch', batch);
    return result;
  }
  private getFormFieldChoices(v: z.infer<typeof materialToolSpecs.get_form_field_choices.input>) {
    const batch = this.repository.get('formBatch', v.batchId);
    if (!batch || batch.taskId !== v.taskId || !batch.activeIds.includes(v.fieldId) || batch.status !== 'OPEN') failure('SUBJECT_MISMATCH');
    if (this.task(v.taskId).version !== batch.taskVersion || this.material(v.taskId)!.version !== batch.artifactVersion) failure('VERSION_CONFLICT');
    const current = this.repository.list('observation').filter(o => o.binding.taskId === v.taskId).at(-1);
    if (!current || current.id !== batch.formSnapshotId || current.binding.browserSessionId !== batch.browserSessionId) failure('FORM_REFERENCE_STALE');
    const choices = current.controls.find(c => c.id === v.fieldId)?.choices.filter(c => c.toLocaleLowerCase().includes(v.query.toLocaleLowerCase())) ?? [];
    const page = choices.slice(v.offset, v.offset + 20);
    return { choices: page, total: choices.length, nextOffset: v.offset + page.length < choices.length ? v.offset + page.length : null };
  }
  private saveFormAnswersBatch(v: z.infer<typeof materialToolSpecs.save_form_answers_batch.input>) {
    const batch = this.repository.get('formBatch', v.batchId);
    if (!batch || batch.taskId !== v.taskId || batch.artifactId !== v.artifactId || batch.phase !== 'ANSWERS') failure('SUBJECT_MISMATCH');
    this.task(v.taskId);
    const current = this.repository.list('observation').filter(o => o.binding.taskId === v.taskId).at(-1);
    if (!current || current.id !== batch.formSnapshotId || current.access !== 'AVAILABLE' || current.binding.browserSessionId !== batch.browserSessionId) failure('FORM_REFERENCE_STALE');
    const digest = createHash('sha256').update(canonical(v.answers)).digest('hex');
    const receipt = batch.receipts.find(r => r.cursor === v.cursor);
    if (receipt) { if (receipt.digest !== digest) failure('TOOL_CONFLICT'); return receipt.result; }
    const a = this.context(v);
    if (batch.status !== 'OPEN' || batch.cursor !== v.cursor || batch.artifactVersion !== a.version || batch.taskVersion !== v.taskVersion ||
      !same(batch.activeIds, v.answers.map(f => f.fieldId))) failure('FORM_REFERENCE_STALE');
    const saved = this.materialTool('save_form_answers', { taskId: v.taskId, taskVersion: v.taskVersion,
      artifactId: a.id, artifactVersion: a.version, answers: v.answers }) as StructuredArtifact;
    batch.artifactVersion = saved.version; batch.cursor += v.answers.length; batch.activeIds = [];
    batch.taskVersion = this.task(v.taskId).version;
    batch.retries = 0; batch.maxOutputTokens = 8192;
    if (batch.cursor === batch.fieldIds.length) batch.status = 'FINISHED';
    const result = { batchId: batch.id, phase: batch.phase, status: batch.status, artifactVersion: saved.version,
      cursor: batch.cursor, processed: v.answers.length, total: batch.fieldIds.length, next: batch.status === 'OPEN' };
    batch.receipts.push({ cursor: v.cursor, digest, result }); this.repository.save('formBatch', batch);
    return result;
  }
  private applyFields(
    a: StructuredArtifact,
    definitions: z.infer<typeof formFieldsProposalSchema>['fields'],
  ) {
    const fields = definitions.map((raw) => {
      const d = formFieldDefinitionSchema.parse(raw);
      const old = a.formFields.find((f) => f.id === d.id);
      if (
        old &&
        same(
          { ...d },
          {
            id: old.id,
            label: old.label,
            required: old.required,
            category: old.category,
            type: old.type,
            choices: old.choices,
            ...(old.maxLength === undefined ? {} : { maxLength: old.maxLength }),
            ...(old.numeric === undefined ? {} : { numeric: old.numeric }),
          },
        )
      )
        return old;
      return formFieldSchema.parse({
        ...d,
        version: old ? old.version + 1 : 1,
        answer: '',
        evidenceIds: [],
        responseIds: [],
        missingReasons: [],
        status: 'MISSING',
      });
    });
    return this.saveMaterial({ ...a, formFields: fields });
  }
  resolveFile(file: BrowserFile, signal: AbortSignal) {
    signal.throwIfAborted();
    const stored = this.repository.file(file.fileId);
    if (
      !stored ||
      !same(stored.file, file) ||
      createHash('sha256').update(stored.bytes).digest('hex') !== stored.sha256
    )
      failure('ATTACHMENT_UPLOAD_FAILED');
    const a = this.artifact(file.artifactId);
    if (
      !same(version(a), {
        artifactId: file.artifactId,
        artifactVersion: file.artifactVersion,
        resumeVersion: file.resumeVersion,
      })
    )
      failure('APPLICATION_REVIEW_STALE');
    return { file: stored.file, bytes: stored.bytes };
  }
  private async review(
    binding: BrowserBinding,
    a: StructuredArtifact,
    signal: AbortSignal,
    guard: () => void,
  ) {
    const o = await this.browser.observe(binding, signal);
    signal.throwIfAborted();
    guard();
    if (!same(version(this.artifact(a.id)), version(a))) failure('APPLICATION_REVIEW_STALE');
    this.persist(o);
    const issues = [...o.issues];
    if (!a.resumeText.trim() || a.resumeMissing.length) issues.push('简历缺少正文或必要信息');
    if (a.resumeText.trim()) this.evidence(a.resumeEvidenceIds, a.taskId, a.id, true);
    const fields = o.controls
      .filter((c) => c.type !== 'FILE')
      .map((c) => {
        const f = a.formFields.find((f) => f.id === c.id);
        const intendedValue = f?.answer || '';
        if (intendedValue && f) this.evidence(f.evidenceIds, a.taskId, f.id, f.category === 'FACT');
        const status =
          !f || !this.matchesDefinition(c, f) || c.type === 'UNSUPPORTED'
            ? ('UNSUPPORTED' as const)
            : c.validationMessage || c.disabled || c.readOnly || f.missingReasons.length
              ? ('INVALID' as const)
              : !intendedValue && !c.value
                ? ('EMPTY' as const)
                : intendedValue === c.value
                  ? ('MATCHED' as const)
                  : ('MISMATCH' as const);
        return {
          fieldId: c.id,
          label: c.label || c.controlType,
          required: c.required,
          intendedValue,
          observedValue: c.value,
          evidenceIds: f?.evidenceIds || [],
          status,
        };
      });
    for (const field of a.formFields.filter((f) => !o.controls.some((c) => c.id === f.id))) {
      fields.push({
        fieldId: field.id,
        label: field.label,
        required: field.required,
        intendedValue: field.answer,
        observedValue: '',
        evidenceIds: field.evidenceIds,
        status: 'UNSUPPORTED',
      });
      issues.push(`材料字段未出现在当前实际网页：${field.label}`);
    }
    const attachments = o.controls
      .filter((c) => c.type === 'FILE')
      .map((c) => {
        if (!c.files.length)
          return { attachmentId: c.id, required: c.required, status: 'EMPTY' as const };
        const uploaded = c.files.length === 1 ? this.findFile(a, c.files[0]) : undefined;
        return {
          attachmentId: c.id,
          required: c.required,
          status: uploaded && !c.validationMessage ? ('UPLOADED' as const) : ('FAILED' as const),
          ...(uploaded ? { file: uploaded, observedFileName: c.files[0].name } : {}),
        };
      });
    const blocked =
      issues.length ||
      fields.some((f) => f.status !== 'MATCHED' && !(f.status === 'EMPTY' && !f.required)) ||
      attachments.some((f) => f.status !== 'UPLOADED' && !(f.status === 'EMPTY' && !f.required));
    const review = observedApplicationReviewSchema.parse({
      id: randomUUID(),
      observationId: o.observationId,
      binding: o.binding,
      material: version(a),
      formSnapshotId: o.id,
      observedAt: o.observedAt,
      expiresAt: new Date(
        Date.parse(o.observedAt) + applicationReviewPolicy.validityMs,
      ).toISOString(),
      fields,
      attachments,
      issues,
      status: o.access !== 'AVAILABLE' ? 'NEEDS_USER' : blocked ? 'BLOCKED' : 'READY',
    });
    this.repository.transaction(() => {
      this.repository.save('review', review);
      this.repository.save('reviewBasis', {
        id: review.id,
        evidenceDigest: this.reviewEvidenceDigest(a),
        jobVersion: this.task(a.taskId).jobVersion,
      });
    });
    return review;
  }
  private reviewEvidenceDigest(a: StructuredArtifact) {
    const ids = [
      ...new Set([...a.resumeEvidenceIds, ...a.formFields.flatMap((f) => f.evidenceIds)]),
    ].sort();
    return createHash('sha256')
      .update(
        canonical({
          evidence: ids.map((id) => this.career.require('evidence', id)),
          facts: this.career
            .profile()
            .entries.filter((item) => item.evidenceIds.some((id) => ids.includes(id)))
            .sort((x, y) => x.key.localeCompare(y.key)),
        }),
      )
      .digest('hex');
  }
  private findFile(a: StructuredArtifact, observed: import('../ports/browser.js').ObservedFile) {
    // Only files actually exported by this instance and bound to this material can match.
    for (const file of this.exportedFiles(a.id)) {
      const stored = this.repository.file(file.fileId)!;
      if (
        file.artifactVersion === a.version &&
        file.resumeVersion === a.resumeVersion &&
        file.fileName === observed.name &&
        file.mimeType === observed.mimeType &&
        file.byteLength === observed.byteLength &&
        stored.sha256 === observed.sha256
      )
        return file;
    }
    return undefined;
  }
  private exportedFiles(artifactId: string) {
    return this.repository.files().filter((f) => f.artifactId === artifactId);
  }
  private makeCard(w: WorkItem, review: Review) {
    this.repository.transaction(() => {
      for (const c of this.repository
        .list('card')
        .filter((c) => c.subject.id === w.subject.id && c.status === 'OPEN'))
        this.repository.save('card', { ...c, status: 'STALE', version: c.version + 1 });
      const task = this.task(w.subject.id);
      const card = submissionReviewCardSchema.parse({
        ...meta(),
        sessionId: w.sessionId,
        workItemId: w.id,
        subject: { kind: 'task', id: task.id, version: task.version },
        kind: 'review',
        title: '确认本次申请并授权提交',
        explanation: '核对实际网页答案和附件后，授权 Agent 提交一次。',
        acceptsText: false,
        status: 'OPEN',
        expiresAt: review.expiresAt,
        payload: { reviewId: review.id, material: review.material },
        options: [
          {
            id: 'authorize_submission',
            intent: 'authorize_submission',
            label: '确认并提交',
            requiresConfirmation: true,
          },
          {
            id: 'revise_material',
            intent: 'revise_material',
            label: '继续修改',
            requiresConfirmation: false,
          },
          {
            id: 'cancel_task',
            intent: 'cancel_task',
            label: '取消申请',
            requiresConfirmation: false,
          },
        ],
      });
      this.repository.save('card', card);
    });
  }
  /** Refresh an expired, not-yet-authorized card without model calls or webpage writes. */
  async refreshExpiredReview(w: WorkItem, signal: AbortSignal, guard: () => void) {
    const card = this.repository
      .list('card')
      .filter((c) => c.subject.id === w.subject.id && c.status === 'OPEN')
      .at(-1);
    if (!card || Date.now() < Date.parse(card.expiresAt)) return false;
    const old = this.repository.get('review', card.payload.reviewId);
    if (!old) failure('APPLICATION_REVIEW_STALE');
    const task = this.task(card.subject.id);
    if (task.version !== card.subject.version) failure('APPLICATION_REVIEW_STALE');
    const material = this.material(task.id)!;
    const fresh = await this.review(old.binding, material, signal, guard);
    this.repository.transaction(() => {
      guard();
      if (!same(version(this.artifact(material.id)), version(material)))
        failure('APPLICATION_REVIEW_STALE');
      const current = this.repository.get('card', card.id);
      if (!current || current.status !== 'OPEN' || current.version !== card.version)
        failure('CARD_CLOSED');
      if (fresh.status === 'READY') this.makeCard(w, fresh);
      else
        this.repository.save('card', { ...current, status: 'STALE', version: current.version + 1 });
    });
    return true;
  }
  respond(id: string, command: Command) {
    return this.career.store.once(
      `command:${command.operationId}`,
      {
        action: 'interaction.respond',
        target: id,
        expectedVersion: command.expectedVersion,
        input: command.input,
      },
      () =>
        this.repository.transaction(() => {
          const card = this.repository.get('card', id);
          if (!card) failure('NOT_FOUND');
          requireVersion(card.version, command.expectedVersion);
          if (card.status !== 'OPEN') failure('CARD_CLOSED');
          if (Date.now() >= Date.parse(card.expiresAt)) failure('CARD_EXPIRED');
          const input = respondInput.parse(command.input);
          const option = card.options.find((o) => o.id === input.optionId);
          if (!option) failure('SUBMISSION_AUTHORIZATION_REQUIRED');
          const task = this.task(card.subject.id);
          if (task.version !== card.subject.version) failure('APPLICATION_REVIEW_STALE');
          if (input.text?.trim()) failure('TEXT_NOT_ALLOWED');
          if (option.intent !== 'authorize_submission') {
            this.repository.save('card', {
              ...card,
              status: option.intent === 'cancel_task' ? 'CANCELLED' : 'STALE',
              version: card.version + 1,
            });
            if (option.intent === 'cancel_task') {
              for (const work of this.career.store
                .list('workItem')
                .filter(
                  (w) =>
                    w.subject.id === task.id &&
                    ['RUNNING', 'WAITING_INPUT', 'QUEUED'].includes(w.status),
                ))
                this.career.store.put('workItem', {
                  ...work,
                  status: 'CANCELLED',
                  generation: work.generation + 1,
                  leaseUntil: undefined,
                });
              const o = this.repository
                .list('observation')
                .filter((o) => o.binding.taskId === task.id)
                .at(-1);
              if (o)
                void this.browser
                  .closeSession(o.binding.browserSessionId, new AbortController().signal)
                  .catch(() => {});
              return this.career.store.put('task', { ...task, status: 'CANCELLED' });
            }
            return this.career.enqueue(
              { kind: 'task', id: task.id, version: task.version },
              'prepare-and-apply',
              'revise-material',
              {},
              `v2-revise:${id}`,
            );
          }
          const a = this.material(task.id)!;
          const review = this.repository.get('review', card.payload.reviewId);
          if (!review || review.status !== 'READY') failure('APPLICATION_NOT_READY');
          validate(submissionAuthorizationInteractionSchema, {
            card,
            input,
            currentReviewId: review.id,
            currentMaterial: version(a),
            currentTaskId: task.id,
            currentTaskVersion: task.version,
            submittedAt: now(),
          });
          if (Date.now() >= Date.parse(review.expiresAt))
            failure('SUBMISSION_AUTHORIZATION_EXPIRED');
          this.evidence(a.resumeEvidenceIds, a.taskId, a.id, true);
          for (const f of a.formFields.filter((f) => f.answer))
            this.evidence(f.evidenceIds, a.taskId, f.id, f.category === 'FACT');
          const confirmed = readyMaterialSchema.parse({
            ...a,
            resumeStatus: 'CONFIRMED',
            formFields: a.formFields.map((f) => ({
              ...f,
              status: f.answer ? 'CONFIRMED' : f.status,
            })),
          });
          const response = this.career.store.put('response', {
            ...meta(),
            cardId: card.id,
            cardVersion: card.version,
            optionId: option.id,
            scope: 'SUBJECT',
            operationId: command.operationId,
          });
          this.repository.save('material', confirmed);
          this.repository.save('card', {
            ...card,
            status: 'ANSWERED',
            version: card.version + 1,
            updatedAt: now(),
          });
          const auth = submissionAuthorizationSchema.parse({
            id: randomUUID(),
            reviewId: review.id,
            responseId: response.id,
            confirmed: true,
            confirmedAt: now(),
            expiresAt: review.expiresAt,
          });
          this.repository.save('authorization', auth);
          let readyTask = task;
          if (readyTask.status !== 'READY') {
            if (readyTask.status === 'AWAITING_CONFIRMATION')
              readyTask = this.career.store.put('task', transitionTask(readyTask, 'NEEDS_REVIEW'));
            readyTask = this.career.store.put('task', transitionTask(readyTask, 'READY'));
          }
          const saved = this.career.store.put(
            'task',
            transitionTask(readyTask, 'AWAITING_CONFIRMATION'),
          );
          const w = this.career.store.get('workItem', card.workItemId);
          if (w && w.status === 'WAITING_INPUT')
            this.career.store.put('workItem', {
              ...w,
              status: 'QUEUED',
              payload: {
                ...w.payload,
                response: { authorization: auth, review, operationId: randomUUID() },
              },
            });
          else
            this.career.enqueue(
              { kind: 'task', id: task.id, version: saved.version },
              'prepare-and-apply',
              'submission-authorized',
              { authorization: auth, review, operationId: randomUUID() },
              `authorization:${auth.id}`,
            );
          return auth;
        }),
    );
  }
  private async submit(
    v: z.infer<typeof browserApplicationToolSpecs.submit_application_form.input>,
    signal: AbortSignal,
    guard: () => void,
  ) {
    const digest = createHash('sha256')
      .update(JSON.stringify({ action: 'submit_application_form', ...v }))
      .digest('hex');
    const previous = this.repository.attempt(v.operationId);
    const used = this.repository.consumed(v.authorizationId);
    if (previous) {
      if (previous.inputDigest !== digest) failure('OPERATION_CONFLICT');
      return this.verify(previous, signal, guard);
    }
    if (used) failure('SUBMISSION_AUTHORIZATION_CONSUMED');
    const { a } = this.materialBinding(v);
    readyMaterialSchema.parse(a);
    const review = this.repository.get('review', v.reviewId);
    const auth = this.repository.get('authorization', v.authorizationId);
    if (!review || !auth || auth.reviewId !== review.id)
      failure('SUBMISSION_AUTHORIZATION_MISMATCH');
    const response = this.career.require('response', auth.responseId);
    const card = this.repository.get('card', response.cardId);
    if (
      !card ||
      card.status !== 'ANSWERED' ||
      response.optionId !== 'authorize_submission' ||
      response.cardVersion !== card.version - 1 ||
      card.payload.reviewId !== review.id
    )
      failure('SUBMISSION_AUTHORIZATION_MISMATCH');
    const fresh = await this.review(v.binding, a, signal, guard);
    const expired =
      Date.now() >= Math.min(Date.parse(review.expiresAt), Date.parse(auth.expiresAt));
    let renewal: RevalidationReceipt | undefined;
    const basis = this.repository.get('reviewBasis', review.id);
    if (expired && this.expiredAuthorization === 'REVALIDATE_UNCHANGED') {
      if (
        !basis ||
        basis.jobVersion !== this.task(a.taskId).jobVersion ||
        basis.evidenceDigest !== this.reviewEvidenceDigest(a)
      )
        failure('APPLICATION_REVIEW_STALE');
      const original = this.repository.get('observation', review.observationId);
      const observed = this.repository.get('observation', fresh.observationId);
      if (
        !original ||
        !observed ||
        !same(original.binding, observed.binding) ||
        !same(original.controls, observed.controls) ||
        observed.access !== 'AVAILABLE' ||
        observed.issues.length
      )
        failure('APPLICATION_REVIEW_STALE');
      const validatedAt = now();
      renewal = applicationRevalidationReceiptSchema.parse({
        id: randomUUID(),
        reviewId: review.id,
        authorizationId: auth.id,
        observationId: fresh.observationId,
        contentDigest: createHash('sha256')
          .update(
            canonical({
              binding: observed.binding,
              controls: observed.controls,
              material: version(a),
            }),
          )
          .digest('hex'),
        validatedAt,
        expiresAt: new Date(Date.parse(validatedAt) + applicationReviewPolicy.validityMs).toISOString(),
      });
    }
    const revalidationInput = {
      review,
      observation: fresh,
      authorization: auth,
      currentBinding: fresh.binding,
      currentMaterial: version(a),
      currentFormSnapshotId: fresh.formSnapshotId,
      now: now(),
    };
    if (renewal)
      validate(renewedSubmissionRevalidationSchema, {
        ...revalidationInput,
        receipt: renewal,
        contentDigest: renewal.contentDigest,
      });
    else validate(submissionRevalidationSchema, revalidationInput);
    const effectiveExpiresAt = renewal?.expiresAt ?? auth.expiresAt;
    if (!this.browser.prepareSubmission || !this.browser.submitPrepared)
      failure('BROWSER_TAKEOVER_REQUIRED');
    const token = await this.browser.prepareSubmission(
      { binding: fresh.binding, formSnapshotId: fresh.formSnapshotId },
      signal,
    );
    guard();
    const attempt: Attempt = {
      operationId: v.operationId,
      authorizationId: auth.id,
      reviewId: review.id,
      binding: v.binding,
      inputDigest: digest,
      startedAt: now(),
      executor: this.executor,
    };
    const claimed = this.repository.transaction(() => {
      guard();
      signal.throwIfAborted();
      if (this.repository.attempt(v.operationId) || this.repository.consumed(auth.id)) return false;
      this.task(a.taskId);
      const current = this.artifact(a.id);
      if (!same(version(current), version(a))) failure('APPLICATION_REVIEW_STALE');
      this.evidence(current.resumeEvidenceIds, current.taskId, current.id, true);
      for (const f of current.formFields.filter((f) => f.answer))
        this.evidence(f.evidenceIds, current.taskId, f.id, f.category === 'FACT');
      if (
        renewal &&
        (basis?.jobVersion !== this.task(a.taskId).jobVersion ||
          basis.evidenceDigest !== this.reviewEvidenceDigest(current))
      )
        failure('APPLICATION_REVIEW_STALE');
      if (Date.now() >= Date.parse(effectiveExpiresAt)) failure('SUBMISSION_AUTHORIZATION_EXPIRED');
      const claimed = this.repository.claim(attempt);
      if (claimed && renewal) this.repository.save('revalidation', renewal);
      return claimed;
    });
    if (!claimed) {
      const concurrent = this.repository.attempt(v.operationId);
      if (!concurrent) failure('SUBMISSION_AUTHORIZATION_CONSUMED');
      if (concurrent.inputDigest !== digest) failure('OPERATION_CONFLICT');
      return this.verify(concurrent, signal, guard);
    }
    try {
      await this.browser.submitPrepared(token, signal, () => {
        guard();
        signal.throwIfAborted();
        this.task(a.taskId);
        if (this.repository.attempt(attempt.operationId)?.executor !== this.executor)
          failure('LEASE_REVOKED');
        const current = this.artifact(a.id);
        if (!same(version(current), version(a))) failure('APPLICATION_REVIEW_STALE');
        this.evidence(current.resumeEvidenceIds, current.taskId, current.id, true);
        for (const field of current.formFields.filter((f) => f.answer))
          this.evidence(field.evidenceIds, current.taskId, field.id, field.category === 'FACT');
        if (
          renewal &&
          (basis?.jobVersion !== this.task(a.taskId).jobVersion ||
            basis.evidenceDigest !== this.reviewEvidenceDigest(current))
        )
          failure('APPLICATION_REVIEW_STALE');
        if (
          renewal &&
          this.repository.get('revalidation', renewal.id)?.contentDigest !== renewal.contentDigest
        )
          failure('APPLICATION_REVALIDATION_REQUIRED');
        if (Date.now() >= Date.parse(effectiveExpiresAt))
          failure('SUBMISSION_AUTHORIZATION_EXPIRED');
      });
    } catch (error) {
      return this.unknown(attempt, error instanceof Error ? error.message : '提交中断');
    }
    return this.verify(attempt, signal, guard);
  }
  private unknown(attempt: Attempt, reason: string): SubmissionResult {
    const current = this.repository.attempt(attempt.operationId)?.result;
    if (current && ['SUCCEEDED', 'FAILED'].includes(current.status)) return current;
    const result: SubmissionResult = {
      operationId: attempt.operationId,
      reviewId: attempt.reviewId,
      authorizationId: attempt.authorizationId,
      binding: attempt.binding,
      checkedAt: now(),
      status: 'UNKNOWN',
      reason: reason.slice(0, 3000) || '结果待核实',
      evidence: [],
    };
    this.repository.finish(attempt.operationId, result);
    return result;
  }
  private async verify(
    attempt: Attempt,
    signal: AbortSignal,
    guard: () => void,
  ): Promise<SubmissionResult> {
    attempt = this.repository.attempt(attempt.operationId) ?? attempt;
    if (attempt.result && !['UNKNOWN', 'WAITING_VERIFICATION'].includes(attempt.result.status)) return attempt.result;
    let evidence: SubmissionResult['evidence'];
    try {
      evidence = (await this.browser.submissionEvidence?.(attempt.binding, signal)) || [];
      guard();
    } catch {
      return this.unknown(attempt, '浏览器会话不可用或网站结果尚无法核实');
    }
    const success = evidence.filter((e) => e.kind !== 'SITE_REJECTION');
    const rejected = evidence.filter((e) => e.kind === 'SITE_REJECTION');
    if (!success.length && !rejected.length) {
      const records = this.repository.list('verification').filter(v => v.submissionOperationId === attempt.operationId);
      if (records.some(v => ['CLAIMED', 'CLICKED'].includes(v.phase) && v.executor === this.executor) && this.verificationRequests.size)
        return this.repository.attempt(attempt.operationId)!.result!;
      if (!records.some(v => ['CLAIMED', 'CLICKED', 'UNKNOWN'].includes(v.phase))) {
        const challenge = await this.browser.verificationChallenge?.(attempt.binding, signal);
        guard();
        if (challenge) {
          const review = this.repository.get('review', attempt.reviewId)!;
          if (!this.repository.get('verification', challenge.id)) this.repository.save('verification', {
            id: challenge.id, submissionOperationId: attempt.operationId, reviewId: review.id,
            binding: attempt.binding, material: review.material, phase: 'WAITING',
          });
          const result: SubmissionResult = { operationId: attempt.operationId, reviewId: attempt.reviewId,
            authorizationId: attempt.authorizationId, binding: attempt.binding, checkedAt: now(),
            status: 'WAITING_VERIFICATION', challengeId: challenge.id, reason: '请在本地输入邮箱验证码', evidence: [] };
          this.repository.finish(attempt.operationId, result);
          return result;
        }
      }
    }
    if ((!success.length && !rejected.length) || (success.length && rejected.length))
      return this.unknown(attempt, '网站尚未提供一致的确认或明确拒绝证据');
    const receipt = {
      operationId: attempt.operationId,
      reviewId: attempt.reviewId,
      authorizationId: attempt.authorizationId,
      binding: attempt.binding,
      checkedAt: now(),
    };
    const result: SubmissionResult = success.length
      ? { ...receipt, status: 'SUCCEEDED', evidence: success }
      : { ...receipt, status: 'FAILED', code: 'SITE_REJECTION', evidence: rejected };
    this.repository.transaction(() => {
      guard();
      this.repository.finish(attempt.operationId, result);
      if (result.status === 'SUCCEEDED') this.recordApplied(attempt.binding.taskId, result.evidence);
      for (const record of this.repository.list('verification').filter(v => v.submissionOperationId === attempt.operationId))
        this.repository.save('verification', { ...record, phase: 'FINISHED' });
    });
    return result;
  }
  private recordApplied(taskId: string, evidence: SubmissionResult['evidence']) {
    const task = this.career.require('task', taskId);
    if (['CANCELLED', 'FAILED'].includes(task.status)) failure('RELATION_CONFLICT');
    if (!this.career.store.list('application').some(a => a.taskId === taskId))
      this.career.store.put('application', { ...meta(), taskId, jobId: task.jobId, status: 'APPLIED',
        evidence: evidence.map(e => e.text).join('\n'),
        history: [{ status: 'APPLIED', text: evidence.map(e => e.text).join('\n'), at: now() }] });
    let completed = task;
    // Manual completion has website evidence but no automatic authorization. Traverse
    // existing task transitions without inventing an authorization or a submit attempt.
    if (completed.status === 'NEEDS_REVIEW') completed = transitionTask(completed, 'READY');
    if (completed.status === 'READY') completed = transitionTask(completed, 'AWAITING_CONFIRMATION');
    if (completed.status === 'AWAITING_CONFIRMATION') this.career.store.put('task', transitionTask(completed, 'COMPLETED'));
    for (const card of this.repository.list('card').filter(c => c.subject.id === taskId && c.status === 'OPEN'))
      this.repository.save('card', { ...card, status: 'STALE', version: card.version + 1, updatedAt: now() });
    for (const work of this.career.store.list('workItem').filter(w => w.subject.kind === 'task' && w.subject.id === taskId && w.status === 'WAITING_INPUT')) {
      this.career.store.put('workItem', { ...work, status: 'SUCCEEDED', leaseUntil: undefined });
      const run = work.lastRunId ? this.career.store.get('run', work.lastRunId) : undefined;
      if (run?.status === 'WAITING_INPUT') this.career.store.put('run', { ...run, status: 'SUCCEEDED', finishedAt: now() });
    }
  }
  private verificationMaterial(review: Review) {
    const task = this.career.require('task', review.binding.taskId);
    if (['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status) || task.jobId !== review.binding.jobId)
      failure('RELATION_CONFLICT');
    const a = this.material(task.id)!;
    if (!same(version(a), review.material)) failure('APPLICATION_REVIEW_STALE');
    const basis = this.repository.get('reviewBasis', review.id);
    if (basis && (basis.jobVersion !== task.jobVersion || basis.evidenceDigest !== this.reviewEvidenceDigest(a)))
      failure('APPLICATION_REVIEW_STALE');
    this.evidence(a.resumeEvidenceIds, a.taskId, a.id, true);
    for (const field of a.formFields.filter(f => f.answer)) this.evidence(field.evidenceIds, a.taskId, field.id, field.category === 'FACT');
  }
  async verification(taskId: string, raw: unknown, signal: AbortSignal): Promise<SubmissionResult> {
    const input = verificationRequestSchema.parse(raw);
    const record = this.repository.get('verification', input.challengeId);
    if (!record || record.binding.taskId !== taskId) failure('VERIFICATION_CHALLENGE_STALE');
    const attempt = this.repository.attempt(record.submissionOperationId);
    if (!attempt) failure('SUBJECT_MISMATCH');
    if (this.verificationRequests.has(input.operationId) || record.phase !== 'WAITING' || record.requestOperationId === input.operationId)
      return this.verify(attempt, signal, () => {});
    const review = this.repository.get('review', record.reviewId)!;
    if (!this.browser.continueVerification) failure('VERIFICATION_UNSUPPORTED');
    const expected = this.repository.get('observation', review.observationId);
    if (!expected) failure('APPLICATION_REVIEW_STALE');
    this.repository.transaction(() => {
      if (this.repository.get('verification', record.id)?.phase !== 'WAITING') failure('VERIFICATION_IN_PROGRESS');
      this.repository.save('verification', { ...record, phase: 'CLAIMED', requestOperationId: input.operationId, executor: this.executor });
    });
    this.verificationRequests.add(input.operationId);
    let clicked = false;
    try {
      this.verificationMaterial(review);
      await this.browser.continueVerification({ binding: record.binding, challengeId: record.id, code: input.code, expected }, signal, () => {
        signal.throwIfAborted();
        this.verificationMaterial(review);
        const current = this.repository.get('verification', record.id)!;
        if (current.phase !== 'CLAIMED' || current.executor !== this.executor) failure('LEASE_REVOKED');
        this.repository.save('verification', { ...current, phase: 'CLICKED' });
        clicked = true;
      });
      this.repository.save('verification', { ...this.repository.get('verification', record.id)!, phase: 'FINISHED' });
      return await this.verify(attempt, signal, () => this.verificationMaterialUnlessCompleted(review));
    } catch (error) {
      const current = this.repository.get('verification', record.id)!;
      if (clicked && error instanceof DomainError && error.code === 'VERIFICATION_REJECTED') {
        this.repository.save('verification', { ...current, phase: 'FINISHED' });
        return this.verify(attempt, signal, () => this.verificationMaterialUnlessCompleted(review));
      }
      if (!clicked && error instanceof DomainError && ['VERIFICATION_CODE_INVALID', 'VERIFICATION_INTERRUPTED'].includes(error.code)) {
        this.repository.save('verification', { ...current, phase: 'WAITING' });
        if (error.code === 'VERIFICATION_INTERRUPTED')
          throw new DomainError('VERIFICATION_INTERRUPTED', '网站尚未允许提交，本次未点击，请检查页面后重试', 409);
        throw new DomainError('VERIFICATION_CODE_INVALID', '验证码未通过网页校验', 409);
      }
      if (!clicked && error instanceof DomainError && ['APPLICATION_REVIEW_STALE', 'VERIFICATION_CHALLENGE_STALE', 'BROWSER_SESSION_CLOSED'].includes(error.code)) {
        this.repository.save('verification', { ...current, phase: 'FINISHED' });
        this.unknown(attempt, '本次验证码未点击提交，申请内容、挑战或会话已变化，请重新核对');
        throw new DomainError(error.code, '申请内容、挑战或会话已变化，请重新核对', 409);
      }
      this.repository.save('verification', { ...current, phase: 'UNKNOWN' });
      return this.unknown(attempt, clicked ? '已尝试提交，结果待核实，请核实网站结果' : '验证执行中断，本次未点击提交，请核实网站结果');
    } finally {
      input.code = '';
      if (raw && typeof raw === 'object' && 'code' in raw) (raw as { code: string }).code = '';
      this.verificationRequests.delete(input.operationId);
    }
  }
  private verificationMaterialUnlessCompleted(review: Review) {
    if (this.career.require('task', review.binding.taskId).status !== 'COMPLETED') this.verificationMaterial(review);
  }
  async verifyBrowserSubmission(taskId: string, signal: AbortSignal) {
    const manual = this.repository.list('manualSubmission').find(r => r.binding.taskId === taskId);
    if (manual) return manual;
    const attempt = this.repository.attempts().filter(a => a.binding.taskId === taskId).at(-1);
    if (attempt) {
      // Surface session loss to the local UI so polling stops.
      if (!attempt.result || ['UNKNOWN', 'WAITING_VERIFICATION'].includes(attempt.result.status))
        await this.browser.observe(attempt.binding, signal);
      return this.verify(attempt, signal, () => {
        const task = this.career.require('task', taskId);
        if (['CANCELLED', 'FAILED'].includes(task.status)) failure('RELATION_CONFLICT');
      });
    }
    const review = this.repository.list('review').filter(r => r.binding.taskId === taskId && r.status === 'READY').at(-1);
    if (!review) failure('APPLICATION_REVIEW_REQUIRED');
    this.verificationMaterial(review);
    const evidence = await this.browser.submissionEvidence?.(review.binding, signal) ?? [];
    this.verificationMaterial(review);
    if (!evidence.length || evidence.some(e => e.kind === 'SITE_REJECTION')) return { status: 'UNKNOWN' as const, reason: '网站尚未提供一致的成功证据' };
    const result = manualSubmissionSchema.parse({ id: randomUUID(), reviewId: review.id, binding: review.binding,
      checkedAt: now(), source: 'BROWSER_MANUAL', status: 'SUCCEEDED', evidence });
    return this.repository.transaction(() => {
      const previous = this.repository.list('manualSubmission').find(r => r.binding.taskId === taskId);
      if (previous) return previous;
      this.repository.save('manualSubmission', result);
      this.recordApplied(taskId, evidence);
      return result;
    });
  }
  blocking(w: WorkItem, includeMissing = false) {
    if (w.subject.kind !== 'task' || !this.isV2(w.subject.id)) return false;
    const a = this.material(w.subject.id)!;
    const task = this.career.require('task', a.taskId);
    if (['COMPLETED', 'CANCELLED'].includes(task.status)) return false;
    const observation = this.repository
      .list('observation')
      .filter((o) => o.binding.taskId === a.taskId)
      .at(-1);
    const attempt = this.repository
      .attempts()
      .filter((a) => a.binding.taskId === task.id)
      .at(-1);
    return (
      this.hasBlockingCard(w) ||
      includeMissing ||
      (!!attempt && (!attempt.result || ['UNKNOWN', 'WAITING_VERIFICATION'].includes(attempt.result.status))) ||
      (!!observation && observation.access !== 'AVAILABLE')
    );
  }
  hasBlockingCard(w: WorkItem) {
    if (w.subject.kind !== 'task' || !this.isV2(w.subject.id)) return false;
    const task = this.career.require('task', w.subject.id);
    const a = this.material(task.id)!;
    return (
      this.repository
        .list('card')
        .some(
          (c) =>
            c.subject.id === task.id &&
            c.subject.version === task.version &&
            c.status === 'OPEN' &&
            Date.now() < Date.parse(c.expiresAt) &&
            same(c.payload.material, version(a)),
        ) ||
      this.career.store
        .list('card')
        .some(
          (c) =>
            c.payload.applicationV2 === true &&
            c.subject.id === task.id &&
            c.subject.version === task.version &&
            c.status === 'OPEN' &&
            (!c.expiresAt || Date.now() < Date.parse(c.expiresAt)) &&
            c.payload.artifactVersion === a.version,
        )
    );
  }
  state() {
    const reviewValidity = this.repository.list('review').map((review) => {
      const authorization = this.repository
        .list('authorization')
        .find((a) => a.reviewId === review.id);
      const receipt = authorization
        ? this.repository
            .list('revalidation')
            .filter((r) => r.authorizationId === authorization.id)
            .at(-1)
        : undefined;
      const effectiveExpiresAt = receipt?.expiresAt ?? review.expiresAt;
      return {
        reviewId: review.id,
        authorizationId: authorization?.id,
        effectiveExpiresAt,
        status:
          Date.now() >= Date.parse(effectiveExpiresAt)
            ? ('REVALIDATION_REQUIRED' as const)
            : receipt
              ? ('RENEWED' as const)
              : ('CURRENT' as const),
      };
    });
    return {
      materials: this.repository.list('material'),
      proposals: this.repository.list('proposal'),
      reviews: this.repository.list('review'),
      cards: this.repository.list('card'),
      results: this.repository.attempts().flatMap((a) => (a.result ? [a.result] : [])),
      manualSubmissions: this.repository.list('manualSubmission'),
      activation: 'ACTIVE' as const,
      revalidations: this.repository.list('revalidation'),
      reviewValidity,
    };
  }
  contextData(taskId: string) {
    const observations = this.repository
      .list('observation')
      .filter((o) => o.binding.taskId === taskId);
    const cards = this.repository
      .list('card')
      .filter((c) => c.subject.id === taskId && c.status === 'ANSWERED');
    const card = cards.at(-1);
    const authorization = card
      ? this.repository.list('authorization').find((a) => a.reviewId === card.payload.reviewId)
      : undefined;
    const attempt = this.repository
      .attempts()
      .filter((a) => a.binding.taskId === taskId)
      .at(-1);
    return {
      material: this.material(taskId),
      batch: this.repository.list('formBatch').filter(b => b.taskId === taskId).at(-1),
      evidence: this.evidenceForTask(taskId),
      observation: observations.at(-1),
      files: this.repository.files().filter((f) => f.artifactId === this.material(taskId)?.id),
      authorization,
      revalidation: authorization
        ? this.repository
            .list('revalidation')
            .filter((r) => r.authorizationId === authorization.id)
            .at(-1)
        : undefined,
      review: authorization ? this.repository.get('review', authorization.reviewId) : undefined,
      attempt: attempt
        ? { operationId: attempt.operationId, binding: attempt.binding, result: attempt.result }
        : undefined,
    };
  }
  async command(action: string, target: string, c: Command, signal: AbortSignal): Promise<unknown> {
    if (action === 'resume.export') {
      const identity = { action, target, expectedVersion: c.expectedVersion, input: c.input };
      const receipt = this.career.store.receipt<BrowserFile>(`command:${c.operationId}`, identity);
      if (receipt) return receipt.result;
      const v = materialApiContracts['POST artifacts/:id/resume/export'].input.parse(c.input);
      const a = this.artifact(target);
      this.task(a.taskId);
      requireVersion(a.version, c.expectedVersion);
      requireVersion(a.resumeVersion, v.resumeVersion);
      if (!a.resumeText.trim()) failure('MATERIAL_MISSING_INPUT');
      this.evidence(a.resumeEvidenceIds, a.taskId, a.id, true);
      const bytes =
        v.format === 'TXT'
          ? new TextEncoder().encode(a.resumeText)
          : await this.renderer.render(a.resumeText, signal);
      signal.throwIfAborted();
      if (!same(version(this.artifact(a.id)), version(a))) failure('VERSION_CONFLICT');
      const file = resumeExportOutput.parse({
        fileId: randomUUID(),
        ...version(a),
        format: v.format,
        mimeType: v.format === 'TXT' ? 'text/plain' : 'application/pdf',
        fileName: `resume-${a.resumeVersion}.${v.format.toLowerCase()}`,
        byteLength: bytes.length,
        status: a.resumeStatus,
      });
      return this.career.store.once(
        `command:${c.operationId}`,
        { action, target, expectedVersion: c.expectedVersion, input: c.input },
        () => {
          this.repository.saveFile(file, bytes);
          return file;
        },
      );
    }
    return this.career.store.once(
      `command:${c.operationId}`,
      { action, target, expectedVersion: c.expectedVersion, input: c.input },
      () =>
        this.repository.transaction(() => {
          if (action === 'form.questions') {
            const task = this.task(target);
            requireVersion(task.version, c.expectedVersion);
            const v = materialApiContracts['POST tasks/:id/form-questions'].input.parse(c.input);
            const session = this.career.session({
              kind: 'task',
              id: task.id,
              version: task.version,
            });
            const message = this.career.store.put('message', {
              ...meta(),
              sessionId: session.id,
              role: 'user',
              text: v.text,
            });
            return this.career.enqueue(
              { kind: 'task', id: task.id, version: task.version },
              'prepare-and-apply',
              'form-questions',
              { sourceMessageId: message.id },
              `questions:${message.id}`,
            );
          }
          if (action === 'proposal.respond') {
            const p = this.repository.get('proposal', target);
            if (!p) failure('NOT_FOUND');
            requireVersion(p.version, c.expectedVersion);
            if (p.status !== 'OPEN') failure('CARD_CLOSED');
            const v = materialApiContracts['POST material-field-proposals/:id/respond'].input.parse(
              c.input,
            );
            const a = this.context({
              taskId: p.taskId,
              taskVersion: p.taskVersion,
              artifactId: p.artifactId,
              artifactVersion: p.artifactVersion,
            });
            const result = v.confirmed
              ? this.applyFields(a, [
                  ...a.formFields.filter((f) => !p.fields.some((p) => p.id === f.id)),
                  ...p.fields,
                ])
              : { rejected: true as const };
            this.repository.save('proposal', {
              ...p,
              status: v.confirmed ? 'CONFIRMED' : 'REJECTED',
              version: p.version + 1,
            });
            return result;
          }
          const [artifactId, fieldId] = target.split('/');
          const a = this.artifact(artifactId);
          this.task(a.taskId);
          requireVersion(a.version, c.expectedVersion);
          if (action === 'field.edit') {
            const v = materialApiContracts[
              'POST artifacts/:id/form-fields/:fieldId/edit'
            ].input.parse(c.input);
            const f = a.formFields.find((f) => f.id === fieldId);
            if (!f) failure('MATERIAL_FIELD_NOT_FOUND');
            if (f.version !== v.fieldVersion) failure('MATERIAL_FIELD_CONFLICT');
            const evidence = v.answer
              ? this.career.store.put('evidence', {
                  ...meta(),
                  source: 'USER',
                  text: v.answer,
                  subjectId: f.id,
                  scope: 'SUBJECT',
                  revoked: false,
                })
              : undefined;
            Object.assign(
              f,
              formFieldSchema.parse({
                ...f,
                answer: v.answer,
                evidenceIds: evidence ? [evidence.id] : [],
                version: f.version + 1,
                status: v.answer && !f.missingReasons.length ? 'DRAFT' : 'MISSING',
              }),
            );
            return this.saveMaterial(a);
          }
          if (action === 'resume.edit') {
            const v = materialApiContracts['POST artifacts/:id/resume/edit'].input.parse(c.input);
            requireVersion(a.resumeVersion, v.resumeVersion);
            const e = this.career.store.put('evidence', {
              ...meta(),
              source: 'USER',
              text: v.resumeText,
              subjectId: a.id,
              scope: 'SUBJECT',
              revoked: false,
            });
            // Direct user editing is trusted resume input; preserve unresolved missing items.
            return this.saveMaterial({
              ...a,
              resumeText: v.resumeText,
              resumeVersion: a.resumeVersion + 1,
              resumeStatus: 'DRAFT',
              resumeEvidenceIds: [...new Set([...a.resumeEvidenceIds, e.id])],
            });
          }
          if (action === 'material.confirm') {
            const v = materialApiContracts['POST artifacts/:id/confirm'].input.parse(c.input);
            if (v.target.kind === 'RESUME' || v.target.kind === 'ALL') {
              if (v.target.kind === 'RESUME')
                requireVersion(a.resumeVersion, v.target.resumeVersion);
              if (!a.resumeText.trim() || a.resumeMissing.length) failure('MATERIAL_MISSING_INPUT');
              this.evidence(a.resumeEvidenceIds, a.taskId, a.id, true);
              a.resumeStatus = 'CONFIRMED';
            }
            for (const f of a.formFields) {
              if (
                (v.target.kind === 'FORM_FIELD' && f.id !== v.target.fieldId) ||
                v.target.kind === 'RESUME'
              )
                continue;
              if (v.target.kind === 'FORM_FIELD') requireVersion(f.version, v.target.fieldVersion);
              if (f.status === 'MISSING') {
                if (f.required || v.target.kind === 'FORM_FIELD') failure('MATERIAL_MISSING_INPUT');
                continue;
              }
              this.evidence(f.evidenceIds, a.taskId, f.id, f.category === 'FACT');
              f.status = 'CONFIRMED';
            }
            const target = v.target;
            if (target.kind === 'FORM_FIELD' && !a.formFields.some((f) => f.id === target.fieldId))
              failure('MATERIAL_FIELD_NOT_FOUND');
            this.repository.save('material', a);
            return a;
          }
          failure('NOT_FOUND');
        }),
    );
  }
  copy(artifactId: string, fieldId: string) {
    const a = this.artifact(artifactId);
    const f = a.formFields.find((f) => f.id === fieldId);
    if (!f) failure('MATERIAL_FIELD_NOT_FOUND');
    if (!f.answer || f.status === 'MISSING') failure('MATERIAL_MISSING_INPUT');
    return { fieldId: f.id, fieldVersion: f.version, text: f.answer, status: f.status };
  }
  async prepareFiles(w: WorkItem, signal: AbortSignal, guard: () => void) {
    if (w.subject.kind !== 'task' || !this.isV2(w.subject.id)) return;
    const a = this.material(w.subject.id)!;
    if (!a.resumeText.trim() || a.resumeMissing.length) return;
    const o = this.repository
      .list('observation')
      .filter((o) => o.binding.taskId === a.taskId)
      .at(-1);
    const attachments = o?.controls.filter((c) => c.type === 'FILE') || [];
    if (!attachments.length) return;
    const format = attachments.every(
      (c) => c.accept.length && c.accept.every((t) => ['.txt', 'text/plain'].includes(t)),
    )
      ? 'TXT'
      : 'PDF';
    if (
      this.exportedFiles(a.id).some(
        (f) =>
          f.artifactVersion === a.version &&
          f.resumeVersion === a.resumeVersion &&
          f.format === format,
      )
    )
      return;
    guard();
    await this.command(
      'resume.export',
      a.id,
      {
        operationId: randomUUID(),
        expectedVersion: a.version,
        input: { resumeVersion: a.resumeVersion, format },
      },
      signal,
    );
    guard();
  }
  evidenceForTask(taskId: string) {
    const a = this.material(taskId)!;
    const subjects = new Set([taskId, a.id, ...a.formFields.map((f) => f.id)]);
    return this.career.store
      .list('evidence')
      .filter(
        (e) =>
          !e.revoked &&
          ['USER', 'PROFILE_TEXT'].includes(e.source) &&
          (e.scope !== 'SUBJECT' || (!!e.subjectId && subjects.has(e.subjectId))),
      );
  }
  presentClarification(w: WorkItem, raw: unknown) {
    const input = toolSpecs.present_interaction.input.parse(raw);
    if (
      w.subject.kind !== 'task' ||
      input.subject.kind !== 'task' ||
      input.subject.id !== w.subject.id ||
      input.kind !== 'clarification'
    )
      failure('SUBJECT_MISMATCH');
    const task = this.task(w.subject.id);
    requireVersion(task.version, input.subject.version);
    const a = this.material(task.id)!;
    const field = a.formFields.find((f) => f.id === input.field);
    if (!field && input.field !== a.id)
      failure('MATERIAL_FIELD_NOT_FOUND', '澄清必须绑定当前字段或简历');
    const card = this.career.makeCard(
      { kind: 'task', id: task.id, version: task.version },
      'clarification',
      input.title,
      input.explanation,
      [
        {
          id: 'clarify_once',
          intent: 'clarify_once',
          label: '保存本题回答',
          requiresConfirmation: false,
        },
        { id: 'dismiss', intent: 'dismiss', label: '暂不补充', requiresConfirmation: false },
      ],
      {
        applicationV2: true,
        artifactId: a.id,
        artifactVersion: a.version,
        fieldId: field?.id || a.id,
        fieldVersion: field?.version || a.resumeVersion,
      },
      w.id,
    );
    return { id: card.id, version: card.version };
  }
  isClarification(id: string) {
    return this.career.store.get('card', id)?.payload.applicationV2 === true;
  }
  respondClarification(id: string, command: Command) {
    const card = this.career.require('card', id);
    requireVersion(card.version, command.expectedVersion);
    if (card.status !== 'OPEN') failure('CARD_CLOSED');
    if (card.expiresAt && Date.now() >= Date.parse(card.expiresAt)) failure('CARD_EXPIRED');
    const task = this.task(card.subject.id);
    requireVersion(task.version, card.subject.version);
    const a = this.artifact(String(card.payload.artifactId));
    requireVersion(a.version, Number(card.payload.artifactVersion));
    const field = a.formFields.find((f) => f.id === card.payload.fieldId);
    const boundVersion = field?.version || a.resumeVersion;
    requireVersion(boundVersion, Number(card.payload.fieldVersion));
    const input = respondInput.parse(command.input);
    if (input.optionId && !card.options.some((o) => o.id === input.optionId))
      failure('INVALID_OPTION');
    if (input.optionId === 'dismiss') {
      this.career.store.put('card', { ...card, status: 'DISMISSED' });
      return { dismissed: true };
    }
    if (!input.text?.trim()) failure('MATERIAL_MISSING_INPUT', '请填写本题回答');
    const response = this.career.store.put('response', {
      ...meta(),
      cardId: card.id,
      cardVersion: card.version,
      optionId: input.optionId,
      text: input.text,
      scope: 'SUBJECT',
      operationId: command.operationId,
    });
    const evidence = this.career.store.put('evidence', {
      ...meta(),
      source: 'USER',
      text: input.text,
      subjectId: field?.id || a.id,
      scope: 'SUBJECT',
      revoked: false,
    });
    this.career.store.put('card', { ...card, status: 'ANSWERED' });
    for (const n of this.career.store.list('notification').filter((n) => n.cardId === card.id))
      this.career.store.put('notification', { ...n, handledAt: now(), status: 'CANCELLED' });
    const payload = {
      response: {
        responseId: response.id,
        evidenceId: evidence.id,
        artifactId: a.id,
        artifactVersion: a.version,
        fieldId: field?.id || a.id,
        fieldVersion: boundVersion,
        text: input.text,
      },
    };
    const work = card.workItemId ? this.career.store.get('workItem', card.workItemId) : undefined;
    if (work?.status === 'WAITING_INPUT')
      return this.career.store.put('workItem', {
        ...work,
        status: 'QUEUED',
        payload: { ...work.payload, ...payload },
      });
    return this.career.enqueue(
      { kind: 'task', id: task.id, version: task.version },
      'prepare-and-apply',
      'material-answer',
      payload,
      `material-answer:${response.id}`,
    );
  }
}
