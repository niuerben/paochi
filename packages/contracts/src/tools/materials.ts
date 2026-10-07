import { z } from 'zod';
import { id } from '../common/index.js';
import {
  formFieldDefinitionSchema,
  structuredArtifactSchema,
  resumeMissingSchema,
  formAnswerTextSchema,
  formFieldsProposalSchema,
} from '../materials/index.js';

const context = {
  taskId: id,
  taskVersion: z.number().int().positive(),
  artifactId: id,
  artifactVersion: z.number().int().positive(),
};
/** Candidate definitions deliberately excluded from live toolSpecs until execution is implemented. */
export const materialToolSpecs = {
  get_material_context: {
    description: '读取当前任务简历正文、表单字段、逐项版本和缺失项，不读取其他任务材料。',
    input: z.object({ taskId: id }),
    output: structuredArtifactSchema,
    write: false,
  },
  define_form_fields: {
    description:
      '根据当前实际网页快照整理字段，纳入最终申请审阅，无须逐项确认定义；用户粘贴问题仅作补充提案，不冒充网页观察。',
    input: z.object({
      ...context,
      sourceMessageId: id.optional(),
      formSnapshotId: id.optional(),
      fields: z.array(formFieldDefinitionSchema).min(1).max(100),
    }).superRefine((input, ctx) => {
      if (Boolean(input.sourceMessageId) === Boolean(input.formSnapshotId))
        ctx.addIssue({ code: 'custom', message: '必须指定网页快照或补充消息之一' });
      if (new Set(input.fields.map((field) => field.id)).size !== input.fields.length)
        ctx.addIssue({ code: 'custom', message: '字段 ID 必须唯一' });
    }),
    output: formFieldsProposalSchema,
    write: true,
  },
  save_form_answers: {
    description:
      '优先复用已有有效资料，仅询问必要缺项；更新指定字段的答案并引用有效依据。已有资料或新回答均可消除缺失，只有引用回答时校验 Response 关联；保存为 DRAFT，不自动确认或覆盖其他部分。',
    input: z
      .object({
        ...context,
        answers: z
          .array(
            z.object({
              fieldId: id,
              fieldVersion: z.number().int().positive(),
              answer: formAnswerTextSchema,
              evidenceIds: z.array(id),
              responseIds: z.array(id).default([]),
              missingReasons: z.array(z.string().trim().min(1).max(1000)).max(30).default([]),
            }),
          )
          .min(1)
          .max(100),
      })
      .superRefine((input, ctx) => {
        if (new Set(input.answers.map((answer) => answer.fieldId)).size !== input.answers.length)
          ctx.addIssue({ code: 'custom', message: '同一批次不可重复更新字段', path: ['answers'] });
        for (const [index, answer] of input.answers.entries())
          if (answer.answer && !answer.evidenceIds.length)
            ctx.addIssue({
              code: 'custom',
              message: '非空答案必须有用户依据',
              path: ['answers', index, 'evidenceIds'],
            });
      }),
    output: structuredArtifactSchema,
    write: true,
  },
  save_resume_draft: {
    description:
      '仅更新简历正文及其缺失项，不混入表单答案；清除缺失项可引用已有有效资料或新用户回答，资料依据不要求 Response。引用回答时校验关联，更新后重新待确认。',
    input: z.object({
      ...context,
      resumeVersion: z.number().int().positive(),
      resumeText: z.string().min(1).max(30000),
      evidenceIds: z.array(id).min(1),
      missing: z.array(resumeMissingSchema).max(30),
      responseIds: z.array(id).default([]),
      resolvedMissing: z
        .array(
          z.object({
            missingId: id,
            evidenceIds: z.array(id).min(1),
            responseIds: z.array(id).default([]),
          }),
        )
        .max(30)
        .default([]),
    }),
    output: structuredArtifactSchema,
    write: true,
  },
} as const;
export const materialToolPolicy = {
  workflows: ['prepare-and-apply'],
  timeoutMs: 5000,
  idempotency: 'WORK_ITEM_CALL_ID_INPUT_HASH',
  activation: 'NEXT_IMPLEMENTATION_STAGE_ONLY',
} as const;
