import { z } from 'zod';
import { id, date } from '../../foundations/common.js';
import { applicationUrlSchema } from '../../career/sources.js';
import { formFieldDefinitionSchema, formAnswerTextSchema, resumeExportOutput } from '../../career/materials.js';

const text = z.string().trim().min(1).max(3000);
const version = z.number().int().positive();
/** Browser observations preserve the actual value, including surrounding whitespace. */
export const browserObservedTextSchema = z.string()
  .refine((value) => Array.from(value).length <= 10000, '页面回读不能超过 10000 个 Unicode 字符');
/** Observed browser state, issued by the adapter; never derived from the JD. */
export const browserApplicationBindingSchema = z.object({
  preparationId: id,
  jobId: id,
  browserSessionId: id,
  pageUrl: applicationUrlSchema,
  pageRevision: text,
});
export const materialVersionSchema = z.object({ artifactId: id, artifactVersion: version, resumeVersion: version });
export const browserFieldSchema = z.union([
  formFieldDefinitionSchema.safeExtend({ fieldRef: text }),
  z.object({ id, fieldRef: text, label: text, required: z.boolean(), type: z.literal('UNSUPPORTED'), controlType: text }),
]);
export const browserAttachmentSchema = z.object({
  id,
  fieldRef: text,
  label: text,
  required: z.boolean(),
  acceptedMimeTypes: z.array(text).max(30),
  maxBytes: z.number().int().positive().optional(),
});
export const applicationFormSnapshotSchema = z.object({
  // Stable field mapping ID; observationId identifies each actual browser read.
  id,
  observationId: id.optional(),
  binding: browserApplicationBindingSchema,
  observedAt: date,
  fields: z.array(browserFieldSchema).max(100),
  attachments: z.array(browserAttachmentSchema).max(20),
  access: z.enum(['AVAILABLE', 'LOGIN_REQUIRED', 'CAPTCHA_REQUIRED', 'USER_TAKEOVER_REQUIRED']),
}).superRefine((snapshot, ctx) => {
  const controls = [...snapshot.fields, ...snapshot.attachments];
  if (new Set(controls.map((field) => field.id)).size !== controls.length ||
      new Set(controls.map((field) => field.fieldRef)).size !== controls.length)
    ctx.addIssue({ code: 'custom', message: '网页控件 ID 与引用必须唯一' });
});
/** Required on v2 browser boundaries; the original DTO still reads earlier snapshots. */
export const observedApplicationFormSchema = applicationFormSnapshotSchema.safeExtend({ observationId: id });

export const browserFieldResultSchema = z.discriminatedUnion('status', [
  z.object({ fieldId: id, status: z.literal('FILLED'), readback: browserObservedTextSchema }),
  z.object({ fieldId: id, status: z.literal('FAILED'), code: text, message: text }),
  z.object({ fieldId: id, status: z.literal('NEEDS_USER'), code: text, message: text }),
]);
export const browserUploadResultSchema = z.discriminatedUnion('status', [
  z.object({ attachmentId: id, status: z.literal('UPLOADED'), file: resumeExportOutput, observedFileName: text }),
  z.object({ attachmentId: id, status: z.literal('FAILED'), code: text, message: text }),
  z.object({ attachmentId: id, status: z.literal('NEEDS_USER'), code: text, message: text }),
]);
export const applicationFillResultSchema = z.object({
  binding: browserApplicationBindingSchema,
  formSnapshotId: id,
  fields: z.array(browserFieldResultSchema).max(100),
  attachments: z.array(browserUploadResultSchema).max(20),
}).superRefine((result, ctx) => {
  if (new Set(result.fields.map((field) => field.fieldId)).size !== result.fields.length ||
      new Set(result.attachments.map((file) => file.attachmentId)).size !== result.attachments.length)
    ctx.addIssue({ code: 'custom', message: '执行结果不能重复记录同一控件' });
});

export const applicationReviewSchema = z.object({
  id,
  observationId: id.optional(),
  binding: browserApplicationBindingSchema,
  material: materialVersionSchema,
  formSnapshotId: id,
  observedAt: date,
  expiresAt: date,
  fields: z.array(z.object({
    fieldId: id,
    label: text,
    required: z.boolean(),
    intendedValue: formAnswerTextSchema,
    observedValue: browserObservedTextSchema,
    evidenceIds: z.array(id),
    status: z.enum(['MATCHED', 'EMPTY', 'MISMATCH', 'INVALID', 'UNSUPPORTED']),
  })).max(100),
  attachments: z.array(z.object({
    attachmentId: id,
    required: z.boolean(),
    file: resumeExportOutput.optional(),
    observedFileName: text.optional(),
    status: z.enum(['UPLOADED', 'EMPTY', 'FAILED']),
  })).max(20),
  issues: z.array(text).max(100),
  status: z.enum(['READY', 'BLOCKED', 'NEEDS_USER']),
}).superRefine((review, ctx) => {
  if (Date.parse(review.expiresAt) <= Date.parse(review.observedAt))
    ctx.addIssue({ code: 'custom', message: '审阅有效期必须晚于观察时间' });
  if (new Set(review.fields.map((field) => field.fieldId)).size !== review.fields.length ||
      new Set(review.attachments.map((file) => file.attachmentId)).size !== review.attachments.length)
    ctx.addIssue({ code: 'custom', message: '审阅控件 ID 必须唯一' });
  for (const field of review.fields) {
    if (field.status === 'MATCHED' &&
        (!field.observedValue || field.observedValue !== field.intendedValue || !field.evidenceIds.length))
      ctx.addIssue({ code: 'custom', message: '已匹配答案必须有依据且与页面回读一致' });
    if (field.status === 'EMPTY' && (field.observedValue || field.intendedValue))
      ctx.addIssue({ code: 'custom', message: '空项不能隐藏已填或拟填内容' });
  }
  for (const attachment of review.attachments) {
    if (attachment.status === 'EMPTY' && (attachment.file || attachment.observedFileName))
      ctx.addIssue({ code: 'custom', message: '空附件不得携带文件引用或页面文件名' });
    if (attachment.status === 'UPLOADED') {
      if (!attachment.file || !attachment.observedFileName)
        ctx.addIssue({ code: 'custom', message: '上传结果必须包含文件引用及页面回读' });
      if (attachment.file && (attachment.file.artifactId !== review.material.artifactId ||
          attachment.file.artifactVersion !== review.material.artifactVersion ||
          attachment.file.resumeVersion !== review.material.resumeVersion))
        ctx.addIssue({ code: 'custom', message: '简历附件必须属于审阅材料版本' });
    }
  }
  if (review.status === 'READY' && (review.issues.length ||
      review.fields.some((field) => field.status !== 'MATCHED' && !(field.status === 'EMPTY' && !field.required)) ||
      review.attachments.some((file) => file.status !== 'UPLOADED' && !(file.status === 'EMPTY' && !file.required))))
    ctx.addIssue({ code: 'custom', message: '必填项、附件和页面问题未解决时不能进入待提交审阅' });
});
export const observedApplicationReviewSchema = applicationReviewSchema.safeExtend({ observationId: id });

/** Created by application from a real user confirmation, never supplied by the model. */
export const submissionAuthorizationSchema = z.object({
  id,
  reviewId: id,
  responseId: id,
  confirmed: z.literal(true),
  confirmedAt: date,
  expiresAt: date,
}).superRefine((authorization, ctx) => {
  if (Date.parse(authorization.expiresAt) <= Date.parse(authorization.confirmedAt))
    ctx.addIssue({ code: 'custom', message: '授权有效期必须晚于确认时间' });
});

/** Pure contract validation with server-resolved values; not a browser execution guard. */
export const submissionGateSchema = z.object({
  review: applicationReviewSchema,
  authorization: submissionAuthorizationSchema,
  currentBinding: browserApplicationBindingSchema,
  currentMaterial: materialVersionSchema,
  currentFormSnapshotId: id,
  now: date,
}).superRefine((input, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (input.review.status !== 'READY') fail('APPLICATION_NOT_READY');
  if (input.authorization.reviewId !== input.review.id) fail('SUBMISSION_AUTHORIZATION_MISMATCH');
  const now = Date.parse(input.now);
  if (now >= Date.parse(input.authorization.expiresAt) || now >= Date.parse(input.review.expiresAt))
    fail('SUBMISSION_AUTHORIZATION_EXPIRED');
  if (Date.parse(input.authorization.confirmedAt) < Date.parse(input.review.observedAt) ||
      Date.parse(input.authorization.confirmedAt) > now) fail('SUBMISSION_AUTHORIZATION_MISMATCH');
  if (Object.keys(input.review.binding).some((key) =>
      input.review.binding[key as keyof typeof input.review.binding] !==
      input.currentBinding[key as keyof typeof input.currentBinding]) ||
      Object.keys(input.review.material).some((key) =>
      input.review.material[key as keyof typeof input.review.material] !==
      input.currentMaterial[key as keyof typeof input.currentMaterial]) ||
      input.currentFormSnapshotId !== input.review.formSnapshotId) fail('APPLICATION_REVIEW_STALE');
});

/** Final submission requires a new adapter observation after the user's confirmation. */
export const submissionRevalidationSchema = submissionGateSchema.safeExtend({
  review: observedApplicationReviewSchema,
  observation: observedApplicationReviewSchema,
}).superRefine((input, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  const observation = input.observation;
  if (observation.observationId === input.review.observationId || observation.id === input.review.id ||
      Date.parse(observation.observedAt) < Date.parse(input.authorization.confirmedAt) ||
      Date.parse(observation.observedAt) > Date.parse(input.now) ||
      Date.parse(observation.expiresAt) <= Date.parse(input.now))
    fail('APPLICATION_REVALIDATION_REQUIRED');
  if (observation.status !== 'READY') fail('APPLICATION_NOT_READY');
  if (Object.keys(observation.binding).some((key) =>
      observation.binding[key as keyof typeof observation.binding] !==
      input.currentBinding[key as keyof typeof input.currentBinding]) ||
      Object.keys(observation.material).some((key) =>
      observation.material[key as keyof typeof observation.material] !==
      input.currentMaterial[key as keyof typeof input.currentMaterial]) ||
      observation.formSnapshotId !== input.currentFormSnapshotId)
    fail('APPLICATION_REVIEW_STALE');
  const fields = (review: z.infer<typeof applicationReviewSchema>) =>
    JSON.stringify([...review.fields].sort((a, b) => a.fieldId.localeCompare(b.fieldId))
      .map((field) => ({ ...field, evidenceIds: [...field.evidenceIds].sort() })));
  const attachments = (review: z.infer<typeof applicationReviewSchema>) =>
    JSON.stringify([...review.attachments].sort((a, b) => a.attachmentId.localeCompare(b.attachmentId)));
  if (fields(observation) !== fields(input.review) || attachments(observation) !== attachments(input.review))
    fail('APPLICATION_REVIEW_STALE');
});

/** Server-resolved authorization use. Atomic claiming remains an application responsibility. */
export const submissionAuthorizationUseSchema = z.discriminatedUnion('status', [
  z.object({ authorizationId: id, status: z.literal('AVAILABLE') }),
  z.object({ authorizationId: id, status: z.literal('CONSUMED'), operationId: id,
    inputDigest: text, startedAt: date, resultStatus: z.enum(['IN_PROGRESS', 'UNKNOWN', 'WAITING_VERIFICATION', 'SUCCEEDED', 'FAILED']) }),
]);
export const submissionAttemptRequestSchema = z.object({
  authorizationId: id,
  operationId: id,
  inputDigest: text,
  use: submissionAuthorizationUseSchema,
});
export type SubmissionAttemptDisposition =
  | { action: 'START' | 'REPLAY' | 'VERIFY' }
  | { action: 'REJECT'; code: 'SUBMISSION_AUTHORIZATION_MISMATCH' | 'SUBMISSION_AUTHORIZATION_CONSUMED' | 'OPERATION_CONFLICT' };
export function submissionAttemptDisposition(
  input: z.infer<typeof submissionAttemptRequestSchema>,
): SubmissionAttemptDisposition {
  if (input.use.authorizationId !== input.authorizationId)
    return { action: 'REJECT', code: 'SUBMISSION_AUTHORIZATION_MISMATCH' };
  if (input.use.status === 'AVAILABLE') return { action: 'START' };
  if (input.use.operationId !== input.operationId)
    return { action: 'REJECT', code: 'SUBMISSION_AUTHORIZATION_CONSUMED' };
  if (input.use.inputDigest !== input.inputDigest) return { action: 'REJECT', code: 'OPERATION_CONFLICT' };
  return { action: ['IN_PROGRESS', 'UNKNOWN', 'WAITING_VERIFICATION'].includes(input.use.resultStatus) ? 'VERIFY' : 'REPLAY' };
}

export const submissionEvidenceSchema = z.object({
  kind: z.enum(['CONFIRMATION_PAGE', 'SITE_RECEIPT', 'SITE_REJECTION']),
  pageUrl: applicationUrlSchema,
  observedAt: date,
  text,
  siteReference: text.optional(),
});
const receipt = { operationId: id, reviewId: id, authorizationId: id, binding: browserApplicationBindingSchema, checkedAt: date };
export const applicationSubmissionResultSchema = z.discriminatedUnion('status', [
  z.object({ ...receipt, status: z.literal('WAITING_VERIFICATION'), challengeId: id,
    reason: text, evidence: z.array(submissionEvidenceSchema).max(20) }),
  z.object({ ...receipt, status: z.literal('SUCCEEDED'), evidence: z.array(submissionEvidenceSchema).min(1).max(20) })
    .refine((result) => result.evidence.every((evidence) => evidence.kind !== 'SITE_REJECTION'), '提交成功必须有一致的网站确认或回执'),
  z.object({ ...receipt, status: z.literal('FAILED'), code: text,
    evidence: z.array(submissionEvidenceSchema).min(1).max(20) })
    .refine((result) => result.evidence.every((evidence) => evidence.kind === 'SITE_REJECTION'), '明确失败必须有一致的网站拒绝证据'),
  z.object({ ...receipt, status: z.literal('UNKNOWN'), reason: text, evidence: z.array(submissionEvidenceSchema).max(20) }),
]);

export const browserApplicationPolicy = {
  activation: 'NEXT_IMPLEMENTATION_STAGE_ONLY',
  acquisition: 'OBSERVED_WEB_FORM_USER_PASTE_SUPPLEMENT_ONLY',
  pageContent: 'UNTRUSTED_DATA_NEVER_TOOL_AUTHORITY',
  review: 'OBSERVED_VALUES_AND_FILES_NOT_MODEL_CLAIMS',
  authorization: 'EXPLICIT_USER_RESPONSE_BOUND_TO_CURRENT_REVIEW',
  authorizationUse: 'ONE_AUTHORIZATION_ONE_OPERATION_ATOMIC_CLAIM_BEFORE_CLICK',
  formIdentity: 'STABLE_MAPPING_ID_NEW_OBSERVATION_ID_ON_EVERY_READ',
  pageRevision: 'CHANGES_ON_SUBMISSION_RELEVANT_CONTENT_ONLY',
  revalidation: 'NEW_OBSERVATION_AFTER_CONFIRMATION_EXACT_VALUES_AND_FILES',
  observedText: 'PRESERVE_RAW_VALUE_EXACT_COMPARISON',
  takeover: 'SAVE_PROGRESS_RELEASE_LEASE_REREAD_BEFORE_RESUME',
  submission: 'PERSIST_ATTEMPT_BEFORE_CLICK_THEN_VERIFY_SITE_RESULT',
  duplicate: 'REPLAY_SAVED_RESULT_CONFLICT_ON_CHANGED_INPUT',
  interruptedSubmission: 'VERIFY_ONLY_NEVER_AUTOMATICALLY_CLICK_AGAIN',
  unknownResult: 'DO_NOT_MARK_APPLIED_OR_AUTOMATICALLY_RESUBMIT',
  enforcement: 'APPLICATION_RESOLVES_OWNERSHIP_EVIDENCE_AUTHORIZATION_AND_RECEIPTS',
  errors: ['FORM_REFERENCE_STALE', 'APPLICATION_REVIEW_STALE', 'APPLICATION_NOT_READY',
    'SUBMISSION_AUTHORIZATION_MISMATCH', 'SUBMISSION_AUTHORIZATION_EXPIRED', 'SUBMISSION_AUTHORIZATION_CONSUMED',
    'APPLICATION_REVALIDATION_REQUIRED', 'BROWSER_TAKEOVER_REQUIRED',
    'FORM_FIELD_UNSUPPORTED', 'FORM_VALIDATION_FAILED', 'ATTACHMENT_UPLOAD_FAILED',
    'EVIDENCE_REVOKED', 'OPERATION_CONFLICT'],
} as const;

/** Frozen specification scope; this does not activate tools or certify implementation. */
export const applicationContractBaseline = {
  version: '2.0',
  status: 'FROZEN',
  frozenOn: '2026-10-07',
  activation: 'NEXT_IMPLEMENTATION_STAGE_ONLY',
  implementationAccepted: false,
  contracts: ['C-MATERIAL-01', 'C-MATERIAL-02', 'C-MATERIAL-03', 'C-MATERIAL-04',
    'C-APPLICATION-FORM-01', 'C-APPLICATION-FORM-02', 'C-APPLICATION-FORM-03',
    'C-INTERACTION-SUBMISSION-01'],
} as const;






export const applicationReviewPolicy = {
  validityMs: 24 * 60 * 60 * 1000,
  expiredAuthorization: 'REVALIDATE_UNCHANGED',
} as const;

/** Server-created evidence of unchanged content; never accepted from tool input. */
export const applicationRevalidationReceiptSchema = z
  .object({
    id,
    reviewId: id,
    authorizationId: id,
    observationId: id,
    contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
    validatedAt: date,
    expiresAt: date,
  })
  .superRefine((receipt, ctx) => {
    if (
      Date.parse(receipt.expiresAt) !==
      Date.parse(receipt.validatedAt) + applicationReviewPolicy.validityMs
    )
      ctx.addIssue({ code: 'custom', message: 'APPLICATION_REVALIDATION_REQUIRED' });
  });

/** The strict frozen gate remains the default; a matching server receipt extends freshness only. */
export const renewedSubmissionRevalidationSchema = z
  .object({
    review: submissionRevalidationSchema.shape.review,
    observation: submissionRevalidationSchema.shape.observation,
    authorization: submissionRevalidationSchema.shape.authorization,
    currentBinding: submissionRevalidationSchema.shape.currentBinding,
    currentMaterial: submissionRevalidationSchema.shape.currentMaterial,
    currentFormSnapshotId: id,
    now: date,
    receipt: applicationRevalidationReceiptSchema,
    contentDigest: z.string(),
  })
  .superRefine((input, ctx) => {
    const { receipt, review, authorization, observation } = input;
    if (
      receipt.reviewId !== review.id ||
      receipt.authorizationId !== authorization.id ||
      receipt.observationId !== observation.observationId ||
      receipt.contentDigest !== input.contentDigest ||
      Date.parse(receipt.validatedAt) < Date.parse(observation.observedAt) ||
      Date.parse(receipt.validatedAt) < Date.parse(authorization.confirmedAt) ||
      Date.parse(receipt.validatedAt) > Date.parse(input.now) ||
      Date.parse(receipt.expiresAt) <= Date.parse(input.now)
    ) {
      ctx.addIssue({ code: 'custom', message: 'APPLICATION_REVALIDATION_REQUIRED' });
      return;
    }
    // Keep every frozen identity, value and post-confirmation check. Only effective expiry changes.
    const result = submissionRevalidationSchema.safeParse({
      ...input,
      review: { ...review, expiresAt: receipt.expiresAt },
      authorization: { ...authorization, expiresAt: receipt.expiresAt },
    });
    if (!result.success)
      for (const issue of result.error.issues)
        ctx.addIssue({ code: 'custom', message: issue.message });
  });






export const verificationRequestSchema = z.object({
  challengeId: id, operationId: id, code: z.string().min(1).max(128),
}).strict();
export const verificationRecordSchema = z.object({
  id, submissionOperationId: id, reviewId: id, binding: browserApplicationBindingSchema,
  material: materialVersionSchema, phase: z.enum(['WAITING', 'CLAIMED', 'CLICKED', 'UNKNOWN', 'FINISHED']),
  requestOperationId: id.optional(), executor: id.optional(),
});
export const manualSubmissionSchema = z.object({
  id, reviewId: id, binding: browserApplicationBindingSchema, checkedAt: date,
  source: z.literal('BROWSER_MANUAL'), status: z.literal('SUCCEEDED'),
  evidence: z.array(submissionEvidenceSchema).min(1).max(20),
}).refine(value => value.evidence.every(e => e.kind === 'CONFIRMATION_PAGE' || e.kind === 'SITE_RECEIPT'));


