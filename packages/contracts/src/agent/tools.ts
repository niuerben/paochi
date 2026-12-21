import { adjustPreferenceWeightInputSchema, preferenceWeightSchema } from '../career/index.js';
import { z } from 'zod';
import { id } from '../foundations/common.js';
import { taskTypeSchema, type Task } from './runtime.js';
import {
  formFieldDefinitionSchema,
  structuredArtifactSchema,
  resumeMissingSchema,
  formAnswerTextSchema,
  formFieldsProposalSchema,
} from '../career/materials.js';
import {
  getJobPageInputSchema,
  getJobPageOutputSchema,
  exportJobsInputSchema,
  exportJobsOutputSchema,
  webSearchInputSchema,
  webSearchOutputSchema,
} from '../infrastructure/browser.js';

export const createTaskInputSchema = z.object({
  priority: z.number().int().optional().describe('后台任务优先级，数值越大越优先，主助手默认 100'),
  type: taskTypeSchema.describe('待创建的任务类型，支持 SEARCH_JOB / RECOMMEND_JOB / MAIN'),
  reason: z.string().trim().min(1).describe('创建任务的原因或业务目标'),
  payload: z.record(z.string(), z.unknown()).default({}).describe('任务执行业务载荷参数'),
  dedupeKey: z.string().optional().describe('去重键'),
});
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

export const createTaskOutputSchema = z.object({
  taskId: id,
  type: taskTypeSchema,
  status: z.literal('QUEUED'),
});
export type CreateTaskOutput = z.infer<typeof createTaskOutputSchema>;

export const rerankJobsInputSchema = z.object({
  jobIds: z.array(id).min(1).max(200).describe('待重排评估的岗位 ID 列表'),
  criteria: z.record(z.string(), z.unknown()).optional().describe('额外评估维度或求职意向约束'),
});
export type RerankJobsInput = z.infer<typeof rerankJobsInputSchema>;

export const rerankJobsOutputSchema = z.object({
  items: z.array(
    z.object({
      jobId: id,
      score: z.number().min(0).max(100).describe('匹配度综合得分 (0~100)'),
      reason: z.string().describe('推荐或排序依据理由'),
      flags: z.array(z.string()).default([]),
    }),
  ),
  total: z.number().int().nonnegative(),
});
export type RerankJobsOutput = z.infer<typeof rerankJobsOutputSchema>;

export const pushJobsInputSchema = z.object({
  recommendations: z
    .array(
      z.object({
        jobId: id,
        score: z.number().min(0).max(100),
        reason: z.string().trim().min(1),
      }),
    )
    .min(1)
    .max(100)
    .describe('经过质检的岗位推荐候选清单'),
});
export type PushJobsInput = z.infer<typeof pushJobsInputSchema>;

export const pushJobsOutputSchema = z.object({
  ok: z.boolean(),
  count: z.number().int().nonnegative(),
  recommendationIds: z.array(id),
});
export type PushJobsOutput = z.infer<typeof pushJobsOutputSchema>;

export const updatePreferenceInputSchema = z.object({
  promptText: z.string().trim().min(1).max(10000).describe('更新后的求职偏好提示词（意向岗位、目标城市、薪资底线、排斥规则等）'),
});
export type UpdatePreferenceInput = z.infer<typeof updatePreferenceInputSchema>;

export const updatePreferenceOutputSchema = z.object({
  ok: z.literal(true),
  version: z.number().int().positive(),
  updatedAt: z.string(),
});
export type UpdatePreferenceOutput = z.infer<typeof updatePreferenceOutputSchema>;

export const toolSpecs = {
  create_task: {
    description: '在任务队列中追加一个异步子任务（如 SEARCH_JOB 岗位发现任务）。',
    input: createTaskInputSchema,
    output: createTaskOutputSchema,
    write: true,
  },
  rerank_jobs: {
    description: '对候选岗位列表执行多维度重排（协同过滤、粗排、精排评估），返回带匹配分值的候选岗位。',
    input: rerankJobsInputSchema,
    output: rerankJobsOutputSchema,
    write: false,
  },
  push_jobs: {
    description: '将质检合格的岗位推荐结果推送持久化至 recommendations 表。',
    input: pushJobsInputSchema,
    output: pushJobsOutputSchema,
    write: true,
  },
  get_jobs: {
    description: '查询本地岗位库。支持按唯一 ID 查详情，或按企业、城市、关键词多维检索候选岗位列表。',
    input: z.object({
      id: id.optional(),
      keyword: z.string().trim().max(100).optional(),
      company: z.string().trim().max(100).optional(),
      location: z.string().trim().max(50).optional(),
      status: z.enum(['OPEN', 'CLOSED', 'ALL']).default('OPEN'),
      limit: z.number().int().min(1).max(20).default(10),
    }),
    output: z.object({
      total: z.number().int().nonnegative(),
      jobs: z.array(
        z.object({
          id: id,
          company: z.string(),
          title: z.string(),
          detailUrl: z.string(),
          applyUrl: z.string().optional(),
          locations: z.array(z.string()),
          salary: z.string().optional(),
          status: z.string(),
          snippet: z.string().max(500),
          text: z.string().max(50000).optional(),
        }),
      ),
    }),
    write: false,
  },
  adjust_preference_weight: {
    description: '按用户本轮表达调整公司、岗位、城市或特质权重。中性咨询不调整。',
    input: adjustPreferenceWeightInputSchema,
    output: z.array(preferenceWeightSchema),
    write: true,
  },
  update_preference: {
    description: '更新用户的求职偏好提示词（意向岗位、目标城市、薪资底线、排斥规则等）。用户表达偏好变更或不感兴趣反馈时调用。',
    input: updatePreferenceInputSchema,
    output: updatePreferenceOutputSchema,
    write: true,
  },
};
export type ToolName = keyof typeof toolSpecs;
/** Success remains the tool's raw DTO; failures do not use the HTTP response envelope. */
export const toolFailureSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});
export const toolResultSchema = (name: ToolName) =>
  z.union([toolFailureSchema, toolSpecs[name].output]);
export const toolPolicies = Object.fromEntries(
  (Object.keys(toolSpecs) as ToolName[]).map((name) => [
    name,
    {
      timeoutMs: 5000,
      category: toolSpecs[name].write ? 'WRITE' : 'READ',
      idempotency: 'WORK_ITEM_CALL_ID_INPUT_HASH',
    },
  ]),
) as Record<
  ToolName,
  {
    timeoutMs: number;
    category: string;
    idempotency: string;
  }
>;

const materialContext = {
  preparationId: id,
  preparationVersion: z.number().int().positive(),
  artifactId: id,
  artifactVersion: z.number().int().positive(),
};
/** Candidate definitions deliberately excluded from live toolSpecs until execution is implemented. */
export const materialToolSpecs = {
  define_form_fields: {
    description:
      '根据当前实际网页快照整理字段，纳入最终申请审阅，无须逐项确认定义；用户粘贴问题仅作补充提案，不冒充网页观察。',
    input: z.object({
      ...materialContext,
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
        ...materialContext,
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
      ...materialContext,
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

/** 浏览器探索与页面交互工具契约 */
export const browserToolSpecs = {
  getJobPage: {
    description:
      '操控浏览器页面并获取精简语义快照。支持 OPEN、OBSERVE、CLICK、FILL、SET_CHECKED；EXTRACT 使用最新 snapshotRef 和根据页面 selector 证据确定的 rowSelector、字段映射，批量读取符合条件的岗位并保存，返回 batchRef。若页面存在下一页翻页器（如 Element UI 的 .btn-next、AntD 的 .ant-pagination-next 等），在 EXTRACT 时务必提供 nextPageSelector（并可指定 maxPages），底层将自动连续快速跨页提取全量岗位。页面未提供编号时省略 platformJobId 映射；不得传脚本或猜测编号、链接。先设置真实筛选，再提取。',
    input: getJobPageInputSchema,
    output: getJobPageOutputSchema,
    write: true,
  },
  exportJobs: {
    description:
      '将实际观察的岗位导出为 CSV 或 JSON。优先提供 batchRefs 引用已保存批次，工具累计同任务同公司全部批次并去重，返回路径、累计条数和新增条数，不需重复传岗位正文。每页提取后立即导出；仅确认分页遍历结束时 collectionStatus=COMPLETE，否则 PARTIAL。也接受直接 jobs 数组，二者不可混用。未观察到的可选字段省略；salary 仅记录明确薪资。',
    input: exportJobsInputSchema,
    output: exportJobsOutputSchema,
    write: true,
  },
  webSearch: {
    description:
      '使用搜索引擎检索互联网公开网页与招聘信息。支持输入关键词查询、目标域名白名单（siteDomains）、中介过滤（excludeAggregators）与招聘大厅偏好（portalType），返回结构化标题、链接、摘要及领域元数据。',
    input: webSearchInputSchema,
    output: webSearchOutputSchema,
    write: false,
  },
} as const;
export type BrowserToolName = keyof typeof browserToolSpecs;
export const browserToolResultSchema = (name: BrowserToolName) =>
  z.union([toolFailureSchema, browserToolSpecs[name].output]);
export const browserToolPolicy = {
  activation: 'ALWAYS_AVAILABLE',
} as const;

export const registryToolInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  input: z.custom<z.ZodType>((val) => typeof val === 'object' && val !== null),
  output: z.custom<z.ZodType>((val) => typeof val === 'object' && val !== null),
  write: z.boolean(),
  execute: z.custom<(input: unknown, task: Task) => Promise<unknown>>((val) => typeof val === 'function'),
});
export type RegistryToolInput = z.infer<typeof registryToolInputSchema>;

export interface ToolRegistryPort {
  getDefinitions(): unknown[];
  execute(call: { id: string; name: string; input: unknown }, task: Task): Promise<unknown>;
  registryTool(input: RegistryToolInput): void;
}

/** 智能体最小工具集矩阵常量 */
export const MAIN_AGENT_TOOLS = ['create_task', 'get_jobs', 'update_preference', 'adjust_preference_weight'] as const;
export const SEARCH_AGENT_TOOLS = ['webSearch', 'getJobPage', 'exportJobs'] as const;
export const RECOMMEND_AGENT_TOOLS = ['rerank_jobs', 'push_jobs'] as const;
