import { describe, expect, it } from 'vitest';
import {
  applicationReviewSchema, applicationFormSnapshotSchema, observedApplicationFormSchema,
  observedApplicationReviewSchema, browserFieldResultSchema, submissionRevalidationSchema,
  submissionAttemptRequestSchema, submissionAttemptDisposition,
  applicationContractBaseline,
} from '../../packages/contracts/src/application-form/index.js';
import {
  submissionReviewCardSchema, submissionAuthorizationInteractionSchema, submissionInteractionOutputs,
} from '../../packages/contracts/src/interaction/application-form.js';
import { browserApplicationToolSpecs } from '../../packages/contracts/src/tools/application-form.js';
import { toolSpecs } from '../../packages/contracts/src/tools/index.js';
import { intentSchema, newCardSchema } from '../../packages/contracts/src/interaction/index.js';
import { interactionOutputs } from '../../packages/contracts/src/api/outputs.js';

const id = () => crypto.randomUUID();
const observedAt = '2026-10-07T00:00:00Z';
const confirmedAt = '2026-10-07T00:01:00Z';
const now = '2026-10-07T00:02:00Z';
const expiresAt = '2026-10-07T00:10:00Z';
const review = () => observedApplicationReviewSchema.parse({
  id: id(), observationId: id(), binding: { taskId: id(), jobId: id(), browserSessionId: id(),
    pageUrl: 'https://example.com/apply', pageRevision: 'revision-1' },
  material: { artifactId: id(), artifactVersion: 1, resumeVersion: 1 },
  formSnapshotId: id(), observedAt, expiresAt, fields: [{ fieldId: id(), label: '姓名', required: true,
    intendedValue: '甲', observedValue: '甲', evidenceIds: [id()], status: 'MATCHED' }],
  attachments: [], issues: [], status: 'READY',
});

describe('frozen specification scope', () => {
  it('matches the documented baseline without activating candidates or certifying business behavior', async () => {
    const { readFile } = await import('node:fs/promises');
    const document = await readFile(new URL('../../docs/form-material-contracts.md', import.meta.url), 'utf8');
    expect(applicationContractBaseline.version).toBe('2.0');
    expect(applicationContractBaseline.status).toBe('FROZEN');
    expect(applicationContractBaseline.activation).toBe('NEXT_IMPLEMENTATION_STAGE_ONLY');
    expect(applicationContractBaseline.implementationAccepted).toBe(false);
    expect(applicationContractBaseline.contracts).toEqual(['C-MATERIAL-01', 'C-MATERIAL-02', 'C-MATERIAL-03',
      'C-MATERIAL-04', 'C-APPLICATION-FORM-01', 'C-APPLICATION-FORM-02', 'C-APPLICATION-FORM-03', 'C-INTERACTION-SUBMISSION-01']);
    expect(document).toContain('规范状态：已冻结为 v2.0');
    expect(document).toContain(applicationContractBaseline.frozenOn);
    for (const contract of applicationContractBaseline.contracts) expect(document).toContain(`## ${contract}：`);
    expect(document).toContain('业务验收未通过');
  });
});
const card = () => {
  const current = review();
  return submissionReviewCardSchema.parse({ id: id(), version: 1, createdAt: observedAt, updatedAt: observedAt,
    sessionId: id(), workItemId: id(), subject: { kind: 'task', id: current.binding.taskId, version: 1 },
    kind: 'review', title: '审阅并授权提交', explanation: '请检查实际网申内容', acceptsText: false,
    status: 'OPEN', expiresAt, payload: { reviewId: current.id, material: current.material },
    options: [{ id: 'submit', label: '授权提交', intent: 'authorize_submission', requiresConfirmation: true },
      { id: 'revise', label: '修改', intent: 'revise_material', requiresConfirmation: false }] });
};
const interaction = () => {
  const current = card();
  return { card: current, input: { optionId: 'submit', confirmed: true }, currentReviewId: current.payload.reviewId,
    currentMaterial: current.payload.material, currentTaskId: current.subject.id, currentTaskVersion: 1, submittedAt: confirmedAt };
};
const revalidation = () => {
  const current = review();
  return { review: current, authorization: { id: id(), reviewId: current.id, responseId: id(), confirmed: true,
    confirmedAt, expiresAt }, currentBinding: current.binding, currentMaterial: current.material,
    currentFormSnapshotId: current.formSnapshotId, now,
    observation: { ...current, id: id(), observationId: id(), observedAt: now } };
};

describe('isolated submission authorization interaction', () => {
  it('requires the dedicated option and explicit confirmation', () => {
    const input = interaction();
    expect(submissionAuthorizationInteractionSchema.safeParse(input).success).toBe(true);
    for (const answer of [{ optionId: 'submit', confirmed: false }, { text: '同意', confirmed: true },
      { optionId: 'revise', confirmed: true }, { optionId: 'confirm_applied', confirmed: true }])
      expect(submissionAuthorizationInteractionSchema.safeParse({ ...input, input: answer }).success).toBe(false);
    expect(submissionReviewCardSchema.safeParse({ ...input.card,
      options: [{ ...input.card.options[0], requiresConfirmation: false }] }).success).toBe(false);
  });
  it('rejects closed, expired and incorrectly bound cards', () => {
    const input = interaction();
    expect(submissionAuthorizationInteractionSchema.safeParse({ ...input,
      card: { ...input.card, status: 'ANSWERED' } }).success).toBe(false);
    expect(submissionAuthorizationInteractionSchema.safeParse({ ...input, submittedAt: expiresAt }).success).toBe(false);
    expect(submissionAuthorizationInteractionSchema.safeParse({ ...input, currentReviewId: id() }).success).toBe(false);
    expect(submissionAuthorizationInteractionSchema.safeParse({ ...input, currentTaskId: id() }).success).toBe(false);
    expect(submissionAuthorizationInteractionSchema.safeParse({ ...input, currentTaskVersion: 2 }).success).toBe(false);
    expect(submissionAuthorizationInteractionSchema.safeParse({ ...input,
      currentMaterial: { ...input.currentMaterial, artifactVersion: 2 } }).success).toBe(false);
  });
  it('keeps the new intent and output isolated from v1', () => {
    expect(intentSchema.safeParse('authorize_submission').success).toBe(false);
    expect(newCardSchema.safeParse(card()).success).toBe(false);
    expect(Object.keys(interactionOutputs)).not.toContain('authorize_submission');
    expect(Object.keys(submissionInteractionOutputs)).toEqual(['authorize_submission']);
    expect(intentSchema.safeParse('confirm_material').success).toBe(true);
    expect(intentSchema.safeParse('confirm_applied').success).toBe(true);
  });
});

describe('single-use submission authorization contract', () => {
  const consumed = (resultStatus = 'UNKNOWN') => {
    const authorizationId = id();
    const operationId = id();
    return { authorizationId, operationId, inputDigest: 'digest-1', use: {
      authorizationId, operationId, status: 'CONSUMED', inputDigest: 'digest-1', startedAt: confirmedAt, resultStatus } };
  };
  it('allows only an unused authorization to start', () => {
    const input = consumed();
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse({ ...input,
      use: { authorizationId: input.authorizationId, status: 'AVAILABLE' } }))).toEqual({ action: 'START' });
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse({ ...input, operationId: id() })))
      .toEqual({ action: 'REJECT', code: 'SUBMISSION_AUTHORIZATION_CONSUMED' });
  });
  it.each(['IN_PROGRESS', 'UNKNOWN'])('allows only verification for %s on the original attempt', (state) => {
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse(consumed(state)))).toEqual({ action: 'VERIFY' });
  });
  it.each(['SUCCEEDED', 'FAILED'])('replays %s without releasing the authorization', (state) => {
    const input = consumed(state);
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse(input))).toEqual({ action: 'REPLAY' });
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse({ ...input, operationId: id() })))
      .toEqual({ action: 'REJECT', code: 'SUBMISSION_AUTHORIZATION_CONSUMED' });
  });
  it('rejects changed content or a different authorization', () => {
    const input = consumed();
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse({ ...input, inputDigest: 'digest-2' })))
      .toEqual({ action: 'REJECT', code: 'OPERATION_CONFLICT' });
    expect(submissionAttemptDisposition(submissionAttemptRequestSchema.parse({ ...input, authorizationId: id() })))
      .toEqual({ action: 'REJECT', code: 'SUBMISSION_AUTHORIZATION_MISMATCH' });
  });
});

describe('browser entry and fresh observations', () => {
  it('opens from task/job references and requires a genuine observation in output', () => {
    const current = review();
    const snapshot = { id: current.formSnapshotId, binding: current.binding, observedAt,
      fields: [], attachments: [], access: 'AVAILABLE' };
    expect(browserApplicationToolSpecs.open_application_form.input.safeParse({ taskId: id(), jobId: id() }).success).toBe(true);
    expect(browserApplicationToolSpecs.open_application_form.output.safeParse(snapshot).success).toBe(false);
    expect(browserApplicationToolSpecs.open_application_form.output.safeParse({ ...snapshot, observationId: id() }).success).toBe(true);
    expect(applicationFormSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(observedApplicationFormSchema.safeParse(snapshot).success).toBe(false);
    expect(Object.keys(toolSpecs)).not.toContain('open_application_form');
  });
  it('allows a new observation of unchanged content without replacing the mapping', () => {
    const input = revalidation();
    expect(input.observation.observationId).not.toBe(input.review.observationId);
    expect(submissionRevalidationSchema.safeParse(input).success).toBe(true);
  });
  it('rejects reused, pre-confirmation and future observations', () => {
    const input = revalidation();
    for (const patch of [{ observationId: input.review.observationId }, { id: input.review.id },
      { observedAt }, { observedAt: expiresAt }])
      expect(submissionRevalidationSchema.safeParse({ ...input, observation: { ...input.observation, ...patch } }).success).toBe(false);
  });
  it('rejects changed mapping, page revision, actual content or omitted fields', () => {
    const input = revalidation();
    for (const patch of [
      { formSnapshotId: id() }, { binding: { ...input.observation.binding, pageRevision: 'revision-2' } },
      { fields: [{ ...input.observation.fields[0], intendedValue: '乙', observedValue: '乙' }] }, { fields: [] },
    ]) expect(submissionRevalidationSchema.safeParse({ ...input, observation: { ...input.observation, ...patch } }).success).toBe(false);
    expect(submissionRevalidationSchema.safeParse({ ...input, currentFormSnapshotId: id() }).success).toBe(false);
  });
  it('rejects changed attachments even if a faulty adapter keeps the same revision', () => {
    const input = revalidation();
    const attachment = { attachmentId: id(), required: false, status: 'EMPTY' };
    expect(submissionRevalidationSchema.safeParse({ ...input,
      observation: { ...input.observation, attachments: [attachment] } }).success).toBe(false);
  });
});

describe('raw review data regression', () => {
  const uploadedFile = (current: ReturnType<typeof review>) => ({ ...current.material, fileId: id(),
    format: 'PDF', mimeType: 'application/pdf', fileName: 'resume.pdf', byteLength: 10, status: 'DRAFT' });
  it('rejects EMPTY attachments carrying either a file or an observed filename', () => {
    const current = review();
    for (const hidden of [{ file: uploadedFile(current) }, { observedFileName: 'resume.pdf' }])
      expect(applicationReviewSchema.safeParse({ ...current,
        attachments: [{ attachmentId: id(), required: false, status: 'EMPTY', ...hidden }] }).success).toBe(false);
  });
  it('requires complete and correctly versioned uploaded attachments', () => {
    const current = review();
    const attachment = { attachmentId: id(), required: true, status: 'UPLOADED',
      file: uploadedFile(current), observedFileName: 'resume.pdf' };
    expect(applicationReviewSchema.safeParse({ ...current, attachments: [attachment] }).success).toBe(true);
    expect(applicationReviewSchema.safeParse({ ...current, attachments: [{ ...attachment, observedFileName: undefined }] }).success).toBe(false);
    expect(applicationReviewSchema.safeParse({ ...current, attachments: [{ ...attachment,
      file: { ...attachment.file, resumeVersion: 2 } }] }).success).toBe(false);
  });
  it('preserves raw readback and refuses to hide surrounding whitespace differences', () => {
    expect(browserFieldResultSchema.parse({ fieldId: id(), status: 'FILLED', readback: ' 甲 ' }))
      .toHaveProperty('readback', ' 甲 ');
    const current = review();
    const changed = { ...current.fields[0], observedValue: ' 甲 ' };
    expect(applicationReviewSchema.safeParse({ ...current, fields: [changed] }).success).toBe(false);
    const mismatch = applicationReviewSchema.parse({ ...current, status: 'BLOCKED',
      fields: [{ ...changed, status: 'MISMATCH' }] });
    expect(mismatch.fields[0]!.observedValue).toBe(' 甲 ');
  });
});
