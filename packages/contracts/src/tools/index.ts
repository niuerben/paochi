import { z } from 'zod';
import { id, subject } from '../common/index.js';
import {
  profileSchema,
  evidenceSchema,
  jobSchema,
  applicationSchema,
  taskSchema,
  artifactSchema,
  offerSchema,
  assessmentSchema,
  profileEntrySchema,
} from '../domain/career.js';
const ref = z.object({ id, version: z.number().int().positive() });
export const toolSpecs = {
  get_profile: {
    description: '读取职业资料与有效依据。',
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
      task: taskSchema.nullable(),
      application: applicationSchema.nullable(),
      artifacts: z.array(artifactSchema),
      offers: z.array(offerSchema),
    }),
    write: false,
  },
  list_evidence: {
    description: '检索当前事项相关且有效的依据。',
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
    description: '保存当前岗位判断。引用真实证据，保留未知字段。',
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
    description: '保存当前准备任务的草稿与缺失项。每个事实引用资料证据。',
    input: z.object({
      taskId: id,
      taskVersion: z.number().int().positive(),
      text: z.string().min(1).max(30000),
      evidenceIds: z.array(id),
      missing: z.array(z.string()).max(30),
    }),
    output: ref,
    write: true,
  },
  propose_profile_change: {
    description: '为用户提出结构化画像修改，等待确认。',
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
export const toolPolicies = Object.fromEntries(
  (Object.keys(toolSpecs) as ToolName[]).map((name) => [
    name,
    {
      workflows:
        name === 'save_assessment'
          ? ['scan-opportunities']
          : ['save_draft', 'save_follow_up', 'get_application_context'].includes(name)
            ? ['prepare-and-apply']
            : ['scan-opportunities', 'prepare-and-apply'],
      timeoutMs: name === 'read_public_source' ? 15000 : 5000,
      category: toolSpecs[name].write ? 'WRITE' : 'READ',
      idempotency: 'WORK_ITEM_CALL_ID_INPUT_HASH',
    },
  ]),
) as Record<
  ToolName,
  {
    workflows: Array<'scan-opportunities' | 'prepare-and-apply'>;
    timeoutMs: number;
    category: string;
    idempotency: string;
  }
>;
