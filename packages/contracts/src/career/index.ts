import { z } from 'zod';
import { base, date, id, known, subject, scope } from '../foundations/common.js';

export { scope };
export * from './jobs.js';
export * from './company.js';
export * from './recommendations.js';

export const preferenceWeightTargetTypeSchema = z.enum(['company', 'job_tag', 'city', 'trait']);
const weightTarget = z.object({
  targetType: preferenceWeightTargetTypeSchema,
  targetKey: z.string().trim().min(1),
  reason: z.string().optional(),
});
export const preferenceWeightSchema = weightTarget.extend({
  score: z.number().int().min(-100).max(100),
  hardBlock: z.boolean(),
  updatedAt: z.string(),
});
export const adjustPreferenceWeightInputSchema = z.object({
  items: z.array(weightTarget.extend({ delta: z.number().int(), hardBlock: z.boolean().optional() })).min(1),
});
export type PreferenceWeight = z.infer<typeof preferenceWeightSchema>;
export type WeightAdjustment = z.infer<typeof adjustPreferenceWeightInputSchema>['items'][number];

export const preferenceAliases: Record<PreferenceWeight['targetType'], Record<string, string[]>> = {
  company: {
    字节跳动: ['字节', 'ByteDance', '抖音'], 腾讯: ['鹅厂', 'Tencent'], 阿里巴巴: ['阿里', '淘天', '阿里云', 'Alibaba'],
    影石: ['影石360', '影石创新', 'Insta360'], 拼多多: ['PDD'], 美团: ['Meituan'], 小红书: ['XHS'],
    百度: ['Baidu'], 快手: ['Kuaishou'], 京东: ['JD'], 网易: ['NetEase'], 华为: ['Huawei'], 小米: ['Xiaomi'],
  },
  job_tag: {
    agent: ['Agent开发', '智能体'], frontend: ['前端', '前端开发'], backend: ['后端', '后端开发', '服务端开发'],
    hr_recruiting: ['HR', '人事', '招聘', '人力资源'], finance: ['财务', '财会', '会计', '总账', '出纳'],
    qa_dev: ['测试开发', '测开'], algorithm: ['算法'], operations: ['运营'], product: ['产品经理'],
    data_engineering: ['大数据开发'], ai_application: ['AI应用开发'],
  },
  city: { 深圳: [], 上海: [], 杭州: [], 广州: [], 北京: [], 成都: [], 南京: [], 武汉: [], 苏州: [], 西安: [] },
  trait: { 外包: ['外派'], 纯销售: ['电话销售', '电销'], 加班: ['996'] },
};

export function normalizeWeightKey(type: PreferenceWeight['targetType'], key: string) {
  const folded = key.trim().toLowerCase().replace(/\s/g, '');
  return Object.entries(preferenceAliases[type]).find(([name, aliases]) =>
    [name, ...aliases].some(x => x.toLowerCase() === folded))?.[0] ?? key.trim();
}

export const preferenceSchema = base.extend({
  promptText: z.string().max(10000),
});

export const resumeSchema = base.extend({
  content: z.string().max(30000),
  isActive: z.boolean().default(true),
});

export const assessmentSchema = z.object({
  reasons: z.array(z.string()).max(8),
  gaps: z.array(z.string()).max(8),
  unknowns: z.array(z.string()).max(8),
  evidenceIds: z.array(id),
  value: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  summary: z.string().max(3000),
});

export const opportunitySchema = base.extend({
  jobId: id,
  jobVersion: z.number().int().positive(),
  profileVersion: z.number().int().positive(),
  assessment: assessmentSchema,
  interest: z.enum(['UNKNOWN', 'LIKE', 'DISLIKE']),
  handling: z.enum(['NEW', 'LATER', 'PREPARING', 'ARCHIVED']),
});

export const feedbackSchema = base.extend({
  subject,
  interest: z.enum(['UNKNOWN', 'LIKE', 'DISLIKE']),
  handling: z.string().optional(),
  reasons: z.array(z.string()),
  text: z.string(),
  scope,
  revoked: z.boolean(),
});

export const preparationSchema = base.extend({
  opportunityId: id,
  jobId: id,
  jobVersion: z.number(),
  profileVersion: z.number(),
  status: z.enum([
    'QUEUED',
    'PREPARING',
    'NEEDS_REVIEW',
    'READY',
    'AWAITING_CONFIRMATION',
    'COMPLETED',
    'CANCELLED',
    'FAILED',
  ]),
  artifactId: id.optional(),
});

export const artifactSchema = base.extend({
  preparationId: id,
  text: z.string().max(30000),
  evidenceIds: z.array(id),
  missing: z.array(z.string()),
  status: z.enum(['DRAFT', 'CONFIRMED']),
});

export const applicationSchema = base.extend({
  preparationId: id,
  jobId: id,
  status: z.enum(['APPLIED', 'TEST', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN']),
  evidence: z.string(),
  history: z.array(z.object({ status: z.string(), text: z.string(), at: date })),
});

export const offerSchema = base.extend({
  applicationId: id,
  title: z.string(),
  conditions: z.object({
    location: known(z.string()),
    salary: known(z.string()),
    salaryAmount: known(z.number().finite().nonnegative()).default({ status: 'unknown' }),
    currency: known(z.string()),
    period: known(z.string()),
    workMode: known(z.string()),
    startDate: known(z.string()),
    deadline: known(date),
  }),
  attitude: z.enum(['UNRATED', 'LIKE', 'DISLIKE', 'MIXED']),
  decision: z.enum(['UNDECIDED', 'ACCEPTED', 'DECLINED', 'EXPIRED']),
  reasons: z.array(z.string()),
  evidence: z.string(),
});

export type Preference = z.infer<typeof preferenceSchema>;
export type Resume = z.infer<typeof resumeSchema>;
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Preparation = z.infer<typeof preparationSchema>;
export type Offer = z.infer<typeof offerSchema>;

