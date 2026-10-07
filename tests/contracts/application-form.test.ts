import { describe, expect, it } from 'vitest';
import {
  applicationFormSnapshotSchema, applicationFillResultSchema, applicationReviewSchema,
  submissionAuthorizationSchema, submissionGateSchema, applicationSubmissionResultSchema,
  browserApplicationPolicy,
} from '../../packages/contracts/src/application-form/index.js';
import {
  browserApplicationToolSpecs, browserApplicationToolResultSchema, browserApplicationToolPolicy,
} from '../../packages/contracts/src/tools/application-form.js';
import {
  structuredArtifactSchema, readyResumeSchema, readyMaterialSchema, formMaterialPolicy,
} from '../../packages/contracts/src/materials/index.js';
import { materialToolSpecs } from '../../packages/contracts/src/tools/materials.js';
import { toolSpecs } from '../../packages/contracts/src/tools/index.js';

const observedAt = '2026-10-07T00:00:00Z';
const confirmedAt = '2026-10-07T00:01:00Z';
const now = '2026-10-07T00:02:00Z';
const expiresAt = '2026-10-07T00:10:00Z';
const binding = () => ({ taskId: crypto.randomUUID(), jobId: crypto.randomUUID(),
  browserSessionId: crypto.randomUUID(), pageUrl: 'https://example.com/jobs/1/apply', pageRevision: 'revision-1' });
const material = () => ({ artifactId: crypto.randomUUID(), artifactVersion: 1, resumeVersion: 1 });
const file = (source = material()) => ({ ...source, fileId: crypto.randomUUID(), format: 'PDF',
  mimeType: 'application/pdf', fileName: 'resume.pdf', byteLength: 1000, status: 'DRAFT' });
const definition = () => ({ id: crypto.randomUUID(), fieldRef: 'observed-control-1', label: '姓名',
  required: true, type: 'TEXT', category: 'FACT' });
const review = () => {
  const source = material();
  return applicationReviewSchema.parse({ id: crypto.randomUUID(), binding: binding(), material: source,
    formSnapshotId: crypto.randomUUID(), observedAt, expiresAt,
    fields: [{ fieldId: crypto.randomUUID(), label: '姓名', required: true, intendedValue: '用户姓名',
      observedValue: '用户姓名', evidenceIds: [crypto.randomUUID()], status: 'MATCHED' }],
    attachments: [{ attachmentId: crypto.randomUUID(), required: true, file: file(source),
      observedFileName: 'resume.pdf', status: 'UPLOADED' }], issues: [], status: 'READY' });
};
const gate = () => {
  const current = review();
  return { review: current, authorization: { id: crypto.randomUUID(), reviewId: current.id,
    responseId: crypto.randomUUID(), confirmed: true, confirmedAt, expiresAt },
    currentBinding: current.binding, currentMaterial: current.material,
    currentFormSnapshotId: current.formSnapshotId, now };
};
const bundle = () => structuredArtifactSchema.parse({ id: crypto.randomUUID(), version: 1,
  createdAt: observedAt, updatedAt: observedAt, formatVersion: 2, taskId: crypto.randomUUID(),
  resumeText: '已有资料生成的简历', resumeVersion: 1, resumeStatus: 'CONFIRMED',
  resumeEvidenceIds: [crypto.randomUUID()], resumeMissing: [],
  formFields: [{ ...definition(), version: 1, answer: '', evidenceIds: [], status: 'MISSING' }] });

describe('v2 existing evidence and independent resume readiness', () => {
  it('accepts existing evidence to resolve resume missing without a new response', () => {
    const source = material();
    const parsed = materialToolSpecs.save_resume_draft.input.parse({ taskId: crypto.randomUUID(), taskVersion: 1,
      ...source, resumeText: '已有经历', evidenceIds: [crypto.randomUUID()], missing: [],
      resolvedMissing: [{ missingId: crypto.randomUUID(), evidenceIds: [crypto.randomUUID()] }] });
    expect(parsed.resolvedMissing[0]!.responseIds).toEqual([]);
    expect(formMaterialPolicy.responseValidation).toBe('ONLY_WHEN_RESPONSE_REFERENCED');
  });
  it('allows a ready resume despite unanswered required form fields', () => {
    const current = bundle();
    expect(readyResumeSchema.safeParse(current).success).toBe(true);
    expect(readyMaterialSchema.safeParse(current).success).toBe(false);
  });
  it.each([
    { resumeStatus: 'DRAFT' },
    { resumeStatus: 'DRAFT', resumeText: '' },
    { resumeStatus: 'DRAFT', resumeEvidenceIds: [] },
    { resumeStatus: 'DRAFT', resumeMissing: [{ id: crypto.randomUUID(), prompt: '缺少经历依据' }] },
  ])('rejects independently unready resume %j', (patch) => {
    expect(readyResumeSchema.safeParse({ ...bundle(), ...patch }).success).toBe(false);
  });
  it('accepts an observed webpage source without requiring a message proposal', () => {
    const input = { taskId: crypto.randomUUID(), taskVersion: 1, ...material(),
      formSnapshotId: crypto.randomUUID(), fields: [definition()] };
    expect(materialToolSpecs.define_form_fields.input.safeParse(input).success).toBe(true);
    expect(materialToolSpecs.define_form_fields.input.safeParse({ ...input, sourceMessageId: crypto.randomUUID() }).success).toBe(false);
    expect(formMaterialPolicy.primaryAcquisition).toBe('OBSERVED_WEB_FORM_THEN_FINAL_APPLICATION_REVIEW');
  });
});

describe('observed form, attachments and per-control outcomes', () => {
  it('binds controls to an actual page and reports unsupported controls', () => {
    const snapshot = { id: crypto.randomUUID(), binding: binding(), observedAt, access: 'AVAILABLE',
      fields: [definition(), { id: crypto.randomUUID(), fieldRef: 'widget', label: '复杂控件',
        required: true, type: 'UNSUPPORTED', controlType: 'custom-widget' }],
      attachments: [{ id: crypto.randomUUID(), fieldRef: 'upload', label: '简历', required: true,
        acceptedMimeTypes: ['application/pdf'], maxBytes: 1000000 }] };
    expect(applicationFormSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(applicationFormSnapshotSchema.safeParse({ ...snapshot, fields: [snapshot.fields[0], snapshot.fields[0]] }).success).toBe(false);
    expect(applicationFormSnapshotSchema.safeParse({ ...snapshot, binding: { ...snapshot.binding, pageUrl: 'http://example.com' } }).success).toBe(false);
  });
  it('requires file references and rejects malformed PDF metadata on upload', () => {
    const source = material();
    const input = { binding: binding(), formSnapshotId: crypto.randomUUID(), material: source,
      fields: [], attachments: [{ attachmentId: crypto.randomUUID(), fieldRef: 'upload', file: file(source) }] };
    expect(browserApplicationToolSpecs.fill_application_form.input.safeParse(input).success).toBe(true);
    expect(browserApplicationToolSpecs.fill_application_form.input.safeParse({ ...input,
      attachments: [{ ...input.attachments[0], file: { ...file(source), fileName: 'fake.txt' } }] }).success).toBe(false);
    expect(browserApplicationToolSpecs.fill_application_form.input.safeParse({ ...input, attachments: [] }).success).toBe(false);
  });
  it('keeps field success, validation failure and failed upload separate', () => {
    const result = { binding: binding(), formSnapshotId: crypto.randomUUID(), fields: [
      { fieldId: crypto.randomUUID(), status: 'FILLED', readback: '姓名' },
      { fieldId: crypto.randomUUID(), status: 'FAILED', code: 'FORM_VALIDATION_FAILED', message: '字数超限' },
      { fieldId: crypto.randomUUID(), status: 'NEEDS_USER', code: 'FORM_FIELD_UNSUPPORTED', message: '需接管' }],
      attachments: [{ attachmentId: crypto.randomUUID(), status: 'FAILED', code: 'ATTACHMENT_UPLOAD_FAILED', message: '上传失败' }] };
    expect(applicationFillResultSchema.safeParse(result).success).toBe(true);
    expect(applicationFillResultSchema.safeParse({ ...result, fields: [{ fieldId: crypto.randomUUID(), status: 'FILLED' }] }).success).toBe(false);
  });
});

describe('review and explicit user authorization', () => {
  it('accepts a current review with a server-resolved explicit authorization', () => {
    expect(submissionGateSchema.safeParse(gate()).success).toBe(true);
    const input = gate();
    expect(submissionAuthorizationSchema.safeParse({ ...input.authorization, confirmed: false }).success).toBe(false);
    expect(submissionAuthorizationSchema.safeParse({ ...input.authorization, responseId: undefined }).success).toBe(false);
  });
  it('rejects a different review, expired authorization and future confirmation', () => {
    const input = gate();
    for (const patch of [{ reviewId: crypto.randomUUID() }, { expiresAt: now }, { confirmedAt: expiresAt }])
      expect(submissionGateSchema.safeParse({ ...input, authorization: { ...input.authorization, ...patch } }).success).toBe(false);
    expect(submissionGateSchema.safeParse({ ...input, review: { ...input.review, expiresAt: now } }).success).toBe(false);
  });
  it('rejects changed page, browser session, job, material and snapshot', () => {
    const input = gate();
    for (const patch of [{ pageRevision: 'new' }, { browserSessionId: crypto.randomUUID() }, { jobId: crypto.randomUUID() }])
      expect(submissionGateSchema.safeParse({ ...input, currentBinding: { ...input.currentBinding, ...patch } }).success).toBe(false);
    expect(submissionGateSchema.safeParse({ ...input, currentMaterial: { ...input.currentMaterial, artifactVersion: 2 } }).success).toBe(false);
    expect(submissionGateSchema.safeParse({ ...input, currentFormSnapshotId: crypto.randomUUID() }).success).toBe(false);
  });
  it('cannot present required missing, mismatched answers or failed attachments as ready', () => {
    const current = review();
    for (const field of [
      { ...current.fields[0], status: 'EMPTY', intendedValue: '', observedValue: '', evidenceIds: [] },
      { ...current.fields[0], observedValue: '不同答案' },
      { ...current.fields[0], evidenceIds: [] },
    ]) expect(applicationReviewSchema.safeParse({ ...current, fields: [field] }).success).toBe(false);
    expect(applicationReviewSchema.safeParse({ ...current, attachments: [{ ...current.attachments[0], status: 'FAILED' }] }).success).toBe(false);
    expect(applicationReviewSchema.safeParse({ ...current, issues: ['网站错误'] }).success).toBe(false);
  });
  it('allows optional empty fields, but rejects files from another material version', () => {
    const current = review();
    expect(applicationReviewSchema.safeParse({ ...current, fields: [{ ...current.fields[0], required: false,
      intendedValue: '', observedValue: '', evidenceIds: [], status: 'EMPTY' }] }).success).toBe(true);
    expect(applicationReviewSchema.safeParse({ ...current, attachments: [{ ...current.attachments[0], file: file() }] }).success).toBe(false);
    const input = gate();
    expect(submissionGateSchema.safeParse({ ...input, review: { ...input.review, status: 'BLOCKED' } }).success).toBe(false);
  });
});

describe('submission receipts and candidate isolation', () => {
  const receipt = () => ({ operationId: crypto.randomUUID(), reviewId: crypto.randomUUID(),
    authorizationId: crypto.randomUUID(), binding: binding(), checkedAt: now });
  const evidence = (kind = 'CONFIRMATION_PAGE') => ({ kind, pageUrl: 'https://example.com/receipt',
    observedAt: now, text: '网站显示申请结果' });
  it('requires site evidence for success and explicit rejection for failure', () => {
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'SUCCEEDED', evidence: [evidence()] }).success).toBe(true);
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'SUCCEEDED', evidence: [] }).success).toBe(false);
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'SUCCEEDED', evidence: [evidence('SITE_REJECTION')] }).success).toBe(false);
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'FAILED', code: 'SITE_REJECTED', evidence: [evidence('SITE_REJECTION')] }).success).toBe(true);
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'FAILED', code: 'TIMEOUT', evidence: [] }).success).toBe(false);
  });
  it('represents unknown results without claiming success or requiring invented evidence', () => {
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'UNKNOWN', reason: '点击后断线', evidence: [] }).success).toBe(true);
    expect(applicationSubmissionResultSchema.safeParse({ ...receipt(), status: 'UNKNOWN', evidence: [] }).success).toBe(false);
    expect(browserApplicationPolicy.interruptedSubmission).toBe('VERIFY_ONLY_NEVER_AUTOMATICALLY_CLICK_AGAIN');
    expect(browserApplicationPolicy.unknownResult).toBe('DO_NOT_MARK_APPLIED_OR_AUTOMATICALLY_RESUBMIT');
    expect(browserApplicationPolicy.duplicate).toBe('REPLAY_SAVED_RESULT_CONFLICT_ON_CHANGED_INPUT');
  });
  it('keeps candidates out of live tools and uses the existing failure shape', () => {
    for (const name of Object.keys(browserApplicationToolSpecs)) expect(Object.keys(toolSpecs)).not.toContain(name);
    expect(browserApplicationToolResultSchema('submit_application_form').safeParse({ ok: false,
      error: { code: 'SUBMISSION_AUTHORIZATION_EXPIRED', message: '重新审阅' } }).success).toBe(true);
    expect(browserApplicationToolPolicy.activation).toBe('NEXT_IMPLEMENTATION_STAGE_ONLY');
    expect(browserApplicationToolPolicy.workflows).toEqual(['prepare-and-apply']);
  });
});
