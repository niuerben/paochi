import { z } from 'zod';
import { base, id } from '../foundations/common.js';
import { applicationUrlSchema } from '../career/sources.js';

/** User-authorized runtime revision; the v2.0 freeze remains a historical baseline. */
export const formControlPolicy = { revision: '2.1', maxObservedChoices: 1000 } as const;
export const numericConstraintsSchema = z.object({
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.union([z.number().finite().positive(), z.literal('any')]).default(1),
});
export function validNumericAnswer(answer: string, numeric: z.infer<typeof numericConstraintsSchema>) {
  if (!answer) return true;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(answer)) return false;
  const value = Number(answer);
  if (!Number.isFinite(value) || (numeric.min !== undefined && value < numeric.min) ||
      (numeric.max !== undefined && value > numeric.max)) return false;
  if (numeric.step === 'any') return true;
  const steps = (value - (numeric.min ?? 0)) / numeric.step;
  return Math.abs(steps - Math.round(steps)) < 1e-8;
}

export const formAnswerTextSchema = z
  .string()
  .trim()
  .refine((value) => Array.from(value).length <= 10000, '答案不能超过 10000 个 Unicode 字符');

export const formFieldDefinitionSchema = z
  .object({
    id,
    label: z.string().trim().min(1).max(300),
    required: z.boolean(),
    category: z.enum(['FACT', 'PREFERENCE', 'NARRATIVE']),
    type: z.enum(['TEXT', 'URL', 'CHOICE']),
    choices: z.array(z.string().trim().min(1).max(300)).max(formControlPolicy.maxObservedChoices).default([]),
    maxLength: z.number().int().min(1).max(10000).optional(),
    numeric: numericConstraintsSchema.optional(),
  })
  .superRefine((field, context) => {
    if (field.numeric && field.type !== 'TEXT')
      context.addIssue({ code: 'custom', message: '数字约束仅适用于 TEXT 数字控件', path: ['numeric'] });
    if (field.numeric?.min !== undefined && field.numeric.max !== undefined && field.numeric.min > field.numeric.max)
      context.addIssue({ code: 'custom', message: '数字范围无效', path: ['numeric'] });
    if (
      field.type === 'CHOICE' &&
      (!field.choices.length || new Set(field.choices).size !== field.choices.length)
    )
      context.addIssue({
        code: 'custom',
        message: 'CHOICE 字段必须有不重复的候选标签',
        path: ['choices'],
      });
    if (field.type !== 'CHOICE' && field.choices.length)
      context.addIssue({
        code: 'custom',
        message: '仅 CHOICE 字段允许候选标签',
        path: ['choices'],
      });
  });
export const formFieldSchema = formFieldDefinitionSchema
  .safeExtend({
    version: z.number().int().positive(),
    answer: formAnswerTextSchema,
    tip: z.string().max(2000).optional(),
    evidenceIds: z.array(id),
    responseIds: z.array(id).default([]),
    missingReasons: z.array(z.string().trim().min(1).max(1000)).max(30).default([]),
    status: z.enum(['MISSING', 'DRAFT', 'CONFIRMED']),
  })
  .superRefine((field, context) => {
    if (field.numeric && !validNumericAnswer(field.answer, field.numeric))
      context.addIssue({ code: 'custom', message: '答案不满足数字控件约束', path: ['answer'] });
    if (
      (field.status === 'MISSING') !==
      (field.answer.length === 0 || field.missingReasons.length > 0)
    )
      context.addIssue({
        code: 'custom',
        message: '空或不完整答案为 MISSING，完整答案须为 DRAFT 或 CONFIRMED',
        path: ['status'],
      });
    if (field.answer && !field.evidenceIds.length)
      context.addIssue({
        code: 'custom',
        message: '答案必须引用有效用户依据',
        path: ['evidenceIds'],
      });
    if (field.maxLength && Array.from(field.answer).length > field.maxLength)
      context.addIssue({ code: 'custom', message: '答案超过字段字符限制', path: ['answer'] });
    if (
      field.answer &&
      field.type === 'URL' &&
      !applicationUrlSchema.safeParse(field.answer).success
    )
      context.addIssue({
        code: 'custom',
        message: '链接答案必须为不含凭据的 HTTPS URL',
        path: ['answer'],
      });
    if (field.answer && field.type === 'CHOICE' && !field.choices.includes(field.answer))
      context.addIssue({
        code: 'custom',
        message: '选择题答案必须是原始候选标签',
        path: ['answer'],
      });
  });

export const resumeMissingSchema = z.object({ id, prompt: z.string().trim().min(1).max(1000) });
/** Candidate v2 DTO; do not replace the live v1 artifact repository schema before migration. */
export const structuredArtifactSchema = base
  .extend({
    formatVersion: z.literal(2),
    preparationId: id,
    resumeText: z.string().max(30000),
    resumeVersion: z.number().int().positive(),
    resumeStatus: z.enum(['DRAFT', 'CONFIRMED']),
    resumeEvidenceIds: z.array(id),
    resumeMissing: z.array(resumeMissingSchema).max(30),
    formFields: z.array(formFieldSchema).max(100),
  })
  .superRefine((artifact, context) => {
    if (new Set(artifact.formFields.map((field) => field.id)).size !== artifact.formFields.length)
      context.addIssue({ code: 'custom', message: '表单字段 ID 必须唯一', path: ['formFields'] });
    if (
      new Set(artifact.resumeMissing.map((item) => item.id)).size !== artifact.resumeMissing.length
    )
      context.addIssue({
        code: 'custom',
        message: '简历缺失项 ID 必须唯一',
        path: ['resumeMissing'],
      });
    if (
      artifact.resumeStatus === 'CONFIRMED' &&
      (!artifact.resumeText.trim() ||
        !artifact.resumeEvidenceIds.length ||
        artifact.resumeMissing.length)
    )
      context.addIssue({
        code: 'custom',
        message: '确认简历必须有正文和依据且无缺失项',
        path: ['resumeStatus'],
      });
  });
export type StructuredArtifact = z.infer<typeof structuredArtifactSchema>;

/** Missing is a projection, never a caller-supplied array that can be cleared independently. */
export function materialMissing(artifact: StructuredArtifact) {
  return [
    ...(!artifact.resumeText.trim() && !artifact.resumeMissing.length
      ? [{ target: 'RESUME' as const, id: artifact.id, prompt: '补充简历正文', blocking: true }]
      : artifact.resumeMissing.map((item) => ({
          target: 'RESUME' as const,
          ...item,
          blocking: true,
        }))),
    ...artifact.formFields
      .filter((field) => field.status === 'MISSING')
      .map((field) => ({
        target: 'FORM_FIELD' as const,
        id: field.id,
        prompt: field.label,
        blocking: field.required,
      })),
  ];
}
export const readyMaterialSchema = structuredArtifactSchema.superRefine((artifact, context) => {
  if (
    artifact.resumeStatus !== 'CONFIRMED' ||
    materialMissing(artifact).some((item) => item.blocking) ||
    artifact.formFields.some(
      (field) => field.status === 'DRAFT' || (field.required && field.status !== 'CONFIRMED'),
    )
  )
    context.addIssue({ code: 'custom', message: '材料及已填写答案必须经用户确认，必填项不得缺失' });
});

/** Resume readiness does not depend on unanswered application form fields. */
export const readyResumeSchema = structuredArtifactSchema.superRefine((artifact, context) => {
  if (
    artifact.resumeStatus !== 'CONFIRMED' ||
    !artifact.resumeText.trim() ||
    !artifact.resumeEvidenceIds.length ||
    artifact.resumeMissing.length
  )
    context.addIssue({ code: 'custom', message: '简历必须有正文和依据、无缺失项并经用户确认' });
});

export const materialTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('RESUME'), resumeVersion: z.number().int().positive() }),
  z.object({
    kind: z.literal('FORM_FIELD'),
    fieldId: id,
    fieldVersion: z.number().int().positive(),
  }),
  z.object({ kind: z.literal('ALL') }),
]);
export const materialClarificationBindingSchema = z.object({
  artifactId: id,
  artifactVersion: z.number().int().positive(),
  fieldId: id,
  fieldVersion: z.number().int().positive(),
});
export const formQuestionsInput = z.object({ text: z.string().trim().min(1).max(30000) });
export const formFieldsProposalSchema = base
  .extend({
    preparationId: id,
    preparationVersion: z.number().int().positive(),
    artifactId: id,
    artifactVersion: z.number().int().positive(),
    sourceMessageId: id.optional(),
    formSnapshotId: id.optional(),
    fields: z.array(formFieldDefinitionSchema).min(1).max(100),
    status: z.enum(['OPEN', 'CONFIRMED', 'REJECTED']),
  })
  .superRefine((proposal, ctx) => {
    if (Boolean(proposal.sourceMessageId) === Boolean(proposal.formSnapshotId))
      ctx.addIssue({ code: 'custom', message: '字段来源必须为网页快照或补充消息之一' });
    if (new Set(proposal.fields.map((field) => field.id)).size !== proposal.fields.length)
      ctx.addIssue({ code: 'custom', message: '字段提案 ID 必须唯一', path: ['fields'] });
  });
export const resumeExportInput = z.object({
  resumeVersion: z.number().int().positive(),
  format: z.enum(['TXT', 'PDF']),
});
export const formFieldCopyOutput = z.object({
  fieldId: id,
  fieldVersion: z.number().int().positive(),
  text: formAnswerTextSchema.refine((value) => value.length > 0),
  status: z.enum(['DRAFT', 'CONFIRMED']),
});
export const resumeExportOutput = z
  .object({
    fileId: id,
    artifactId: id,
    artifactVersion: z.number().int().positive(),
    resumeVersion: z.number().int().positive(),
    format: z.enum(['TXT', 'PDF']),
    mimeType: z.enum(['text/plain', 'application/pdf']),
    fileName: z.string().min(1).max(200),
    byteLength: z.number().int().positive(),
    status: z.enum(['DRAFT', 'CONFIRMED']),
  })
  .superRefine((file, ctx) => {
    if (
      file.mimeType !== (file.format === 'PDF' ? 'application/pdf' : 'text/plain') ||
      !file.fileName.toLowerCase().endsWith(file.format === 'PDF' ? '.pdf' : '.txt')
    )
      ctx.addIssue({ code: 'custom', message: '导出格式、类型和扩展名必须匹配' });
  });

export const formMaterialPolicy = {
  // Retained for the existing pasted-question proposal path, not the v2 primary workflow.
  acquisition: 'USER_PASTED_QUESTIONS_THEN_USER_REVIEW',
  primaryAcquisition: 'OBSERVED_WEB_FORM_THEN_FINAL_APPLICATION_REVIEW',
  existingEvidence: 'REUSE_BEFORE_ASKING_ONLY_NECESSARY_MISSING_INPUT',
  missingResolution: 'VALID_EXISTING_EVIDENCE_OR_NEW_USER_ANSWER',
  responseValidation: 'ONLY_WHEN_RESPONSE_REFERENCED',
  fieldLengthUnit: 'UNICODE_CODE_POINTS',
  missing: 'DERIVED_FROM_SECTION_STATE',
  responseScope: 'CURRENT_TASK_FIELD_ONLY',
  afterUserAnswer: 'PERSIST_USER_EVIDENCE_AND_QUEUE_BOUND_FIELD_UPDATE',
  afterAgentWrite: 'DRAFT_REQUIRES_USER_CONFIRMATION',
  siblingSections: 'PRESERVE_CONTENT_VERSION_AND_CONFIRMATION',
  copy: 'ANSWER_ONLY_NO_LABEL_OR_TIP',
  resumeExport: 'RESUME_ONLY_NEVER_FORM_ANSWERS',
  pdfUnavailable: 'EXPORT_FORMAT_UNAVAILABLE',
  activation: 'NEXT_IMPLEMENTATION_STAGE_ONLY',
} as const;

export const formEvidencePolicy = {
  FACT: {
    sources: ['USER', 'PROFILE_TEXT'],
    userBinding: 'CONFIRMED_PROFILE_OR_THIS_FIELD_USER_INPUT',
  },
  PREFERENCE: {
    sources: ['USER', 'PROFILE_TEXT', 'FEEDBACK'],
    userBinding: 'CURRENT_SCOPE_AND_SUBJECT',
  },
  NARRATIVE: { sources: ['USER', 'PROFILE_TEXT', 'FEEDBACK'], factualClaims: 'APPLY_FACT_RULES' },
} as const;






export const formBatchSchema = base.extend({
  preparationId: id, preparationVersion: z.number().int().positive(),
  artifactId: id, artifactVersion: z.number().int().positive(),
  formSnapshotId: id, browserSessionId: id,
  phase: z.enum(['DEFINE', 'ANSWERS']),
  fieldIds: z.array(id), cursor: z.number().int().nonnegative(),
  size: z.number().int().min(1).max(8), activeIds: z.array(id),
  definitions: z.array(formFieldDefinitionSchema),
  retries: z.number().int().min(0).max(2), maxOutputTokens: z.union([z.literal(8192), z.literal(16384)]),
  receipts: z.array(z.object({ cursor: z.number().int(), digest: z.string(), result: z.record(z.string(), z.unknown()) })),
  status: z.enum(['OPEN', 'FINISHED', 'FAILED']),
});
export type FormBatch = z.infer<typeof formBatchSchema>;
export const formBatchReceiptSchema = z.object({
  batchId: id, phase: z.enum(['DEFINE', 'ANSWERS']), status: z.enum(['OPEN', 'FINISHED', 'FAILED']),
  artifactVersion: z.number().int().positive(), cursor: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(), total: z.number().int().nonnegative(),
  next: z.boolean(),
});


