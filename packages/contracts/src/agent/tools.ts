import { z } from 'zod';
import { id, subject } from '../foundations/common.js';
import type { Task } from './runtime.js';
import {
  profileSchema,
  evidenceSchema,
  jobSchema,
  applicationSchema,
  preparationSchema,
  artifactSchema,
  offerSchema,
  assessmentSchema,
  profileEntrySchema,
} from '../career/index.js';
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
const ref = z.object({ id, version: z.number().int().positive() });
export const toolSpecs = {
  get_profile: {
    description:
      '读取职业资料与当前工作相关的有效依据。subjectId 省略时使用服务端工作上下文；显式对象必须属于当前工作关联对象。',
    input: z.object({ subjectId: z.string().optional() }),
    output: z.object({ profile: profileSchema, evidence: z.array(evidenceSchema) }),
    write: false,
  },
  get_job: {
    description: '读取当前工作关联岗位及 JD 版本。',
    input: z.object({ jobId: id }),
    output: jobSchema,
    write: false,
  },
  get_application_context: {
    description: '读取当前申请或任务的材料、进展和 Offer。',
    input: z.object({ id }),
    output: z.object({
      preparation: preparationSchema.nullable(),
      application: applicationSchema.nullable(),
      artifacts: z.array(artifactSchema),
      offers: z.array(offerSchema),
    }),
    write: false,
  },
  list_evidence: {
    description:
      '检索当前事项相关且有效的依据。省略 subjectId 不表示读取全部证据；SUBJECT 证据仅限绑定事项，反馈归属通过 Feedback.subject 解析。',
    input: z.object({
      subjectId: z.string().optional(),
      limit: z.number().int().min(1).max(30).default(10),
    }),
    output: z.array(evidenceSchema),
    write: false,
  },
  read_public_source: {
    description: '读取已配置 Greenhouse 来源中的岗位。',
    input: z.object({ sourceId: id, resourceId: z.string().regex(/^\d+$/) }),
    output: z.object({ text: z.string(), url: z.string().url(), fetchedAt: z.iso.datetime() }),
    write: false,
  },
  save_assessment: {
    description:
      '保存当前岗位判断。引用相关且未撤销的用户资料、偏好或反馈，遵守证据归属和 scope；模型自述不是证据，未知保留未知。',
    input: z.object({
      jobId: id,
      jobVersion: z.number().int().positive(),
      profileVersion: z.number().int().positive(),
      assessment: assessmentSchema,
    }),
    output: ref,
    write: true,
  },
  save_draft: {
    description:
      '保存当前准备任务的草稿与缺失项。职业事实引用用户资料或用户确认的画像事实依据；反馈和模型自述不能证明经历，事实依据不足列入 missing。',
    input: z.object({
      preparationId: id,
      preparationVersion: z.number().int().positive(),
      text: z.string().min(1).max(30000),
      evidenceIds: z.array(id),
      missing: z.array(z.string()).max(30),
    }),
    output: ref,
    write: true,
  },
  propose_profile_change: {
    description:
      '为用户提出结构化画像修改，等待明确确认。提出及确认时都校验证据有效性、归属和目标 scope；扩大范围只在用户确认后生效。',
    input: z.object({
      profileVersion: z.number().int().positive(),
      entries: z.array(profileEntrySchema).min(1).max(100),
      reason: z.string().max(3000),
    }),
    output: z.object({ proposal: ref, card: ref }),
    write: true,
  },
  present_interaction: {
    description: '展示当前工作澄清卡或 Offer 选择卡；选项由服务端配置。',
    input: z.object({
      subject,
      kind: z.enum(['clarification', 'offer']),
      title: z.string().max(300),
      explanation: z.string().max(3000),
      field: z.string().max(100).optional(),
    }),
    output: ref,
    write: true,
  },
  save_follow_up: {
    description: '把用户提供的申请进展整理为待确认卡片。',
    input: z.object({
      applicationId: id,
      applicationVersion: z.number().int().positive(),
      status: z.enum(['APPLIED', 'TEST', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN']),
      evidence: z.string().min(1).max(10000),
    }),
    output: ref,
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
      timeoutMs: name === 'read_public_source' ? 15000 : 5000,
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



