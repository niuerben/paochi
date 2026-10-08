import { z } from 'zod';
import { id } from '../common/index.js';
import { formBatchReceiptSchema } from '../materials/form-batch.js';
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
  get_form_field_batch: {
    description: '获取固定网页快照的下一批字段；先 DEFINE 完整映射，再 ANSWERS 保存答案。不重新读取浏览器。',
    input: z.object({ ...context, formSnapshotId: id, phase: z.enum(['DEFINE', 'ANSWERS']) }),
    output: formBatchReceiptSchema.extend({
      taskVersion: z.number().int().positive(), artifactId: id, formSnapshotId: id,
      fields: z.array(z.object({
        id, label: z.string(), type: z.enum(['TEXT', 'URL', 'CHOICE']), required: z.boolean(),
        category: z.enum(['FACT', 'PREFERENCE', 'NARRATIVE']).optional(), fieldVersion: z.number().int().positive().optional(),
        choices: z.array(z.string()), choiceCount: z.number().int(), answer: z.string().optional(),
        maxLength: z.number().optional(), numeric: z.unknown().optional(),
      })),
    }), write: true,
  },
  define_form_fields_batch: {
    description: '仅提交当前批次字段 ID 与分类，原始网页定义由服务端补齐；全部完成后一次应用。',
    input: z.object({ ...context, batchId: id, cursor: z.number().int().nonnegative(),
      fields: z.array(z.object({ id, category: z.enum(['FACT', 'PREFERENCE', 'NARRATIVE']) })).min(1).max(8) }),
    output: formBatchReceiptSchema, write: true,
  },
  get_form_field_choices: {
    description: '仅查询当前观察快照中的选项，长列表按文本过滤、分页，不代表网站全部选项。',
    input: z.object({ taskId: id, batchId: id, fieldId: id, query: z.string().max(300).default(''), offset: z.number().int().nonnegative().default(0) }),
    output: z.object({ choices: z.array(z.string()), total: z.number().int(), nextOffset: z.number().int().nullable() }), write: false,
  },
  save_form_answers_batch: {
    description: '整批保存当前字段答案草稿或缺失原因，返回简短进度；失败不部分写入。',
    input: z.object({ ...context, batchId: id, cursor: z.number().int().nonnegative(),
      answers: z.array(z.object({ fieldId: id, fieldVersion: z.number().int().positive(), answer: formAnswerTextSchema,
        evidenceIds: z.array(id), responseIds: z.array(id).default([]), missingReasons: z.array(z.string().min(1).max(1000)).max(30).default([]) })).min(1).max(8) }),
    output: formBatchReceiptSchema, write: true,
  },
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
