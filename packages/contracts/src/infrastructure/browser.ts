import { z } from 'zod';
import { applicationUrlSchema } from '../career/sources.js';
import { base, id } from '../foundations/common.js';
import type { CompanyStorePort } from './store.js';

/**
 * 原始网页搜索/抓取到的候选岗位数据契约
 */
export const rawDiscoveredJobSchema = z.object({
  platformJobId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200),
  company: z.string().trim().max(200),
  location: z.string().trim().optional(),
  salary: z.string().trim().optional(),
  url: applicationUrlSchema.optional(),
  rawSnippet: z.string().trim().optional(),
});
export type RawDiscoveredJob = z.infer<typeof rawDiscoveredJobSchema>;

/** 声明式 DOM 读取，不执行模型提供的脚本。空 selector 表示岗位容器本身。 */
export const jobFieldMappingSchema = z.object({
  selector: z.string().max(1000),
  attribute: z.string().regex(/^(?:href|title|value|id|data-[\w-]+)$/).optional(),
}).strict();
export const jobExtractionSchema = z.object({
  rowSelector: z.string().min(1).max(1000),
  company: z.string().trim().min(1).max(200),
  fields: z.object({
    platformJobId: jobFieldMappingSchema.optional(),
    title: jobFieldMappingSchema,
    location: jobFieldMappingSchema.optional(),
    salary: jobFieldMappingSchema.optional(),
    url: jobFieldMappingSchema.optional(),
    rawSnippet: jobFieldMappingSchema.optional(),
  }).strict(),
}).strict();
export type JobExtraction = z.infer<typeof jobExtractionSchema>;
export const jobBatchSchema = base.extend({
  taskId: id, sourceUrl: applicationUrlSchema, company: z.string().trim().min(1),
  jobs: z.array(rawDiscoveredJobSchema),
  matchedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  errors: z.array(z.object({ row: z.number().int().nonnegative(), reason: z.string() })),
});
export type JobBatch = z.infer<typeof jobBatchSchema>;
/** 写文件前保存 PREPARED，rename 后保存 COMMITTED；崩溃后允许核对新旧摘要重放。 */
export const jobExportSchema = z.object({
  filePath: z.string().min(1), taskId: id, company: z.string().min(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/), identities: z.array(z.string()),
  previousDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  previousIdentities: z.array(z.string()).optional(),
  status: z.enum(['PREPARED', 'COMMITTED']),
});
export type JobExport = z.infer<typeof jobExportSchema>;
export const jobBatchReceiptSchema = z.object({
  batchRef: id, count: z.number().int().nonnegative(), matchedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  preview: z.array(rawDiscoveredJobSchema).max(3),
  errors: z.array(z.object({ row: z.number().int().nonnegative(), reason: z.string() })).max(5),
});

/**
 * 浏览器岗位搜索入参契约
 */
export const jobSearchInputSchema = z.object({
  platform: z.enum(['boss', 'zhaopin', 'custom']),
  keyword: z.string().trim().min(1).max(100),
  city: z.string().trim().optional(),
  pages: z.number().int().min(1).max(10).default(1),
  limit: z.number().int().min(1).max(100).default(30),
});
export type JobSearchInput = z.input<typeof jobSearchInputSchema>;

/**
 * 浏览器搜索执行出参契约
 * 包含成功抓取列表与人机接管（阻碍/验证码/登录）状态
 */
export const jobSearchOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('SUCCESS'),
    jobs: z.array(rawDiscoveredJobSchema),
  }),
  z.object({
    status: z.literal('NEED_TAKEOVER'),
    reason: z.enum(['QR_LOGIN_REQUIRED', 'SLIDER_CAPTCHA', 'SMS_VERIFICATION', 'SECURITY_CHECK']),
    message: z.string(),
    takeoverUrl: z.string().optional(),
  }),
  z.object({
    status: z.literal('FAILED'),
    error: z.string(),
  }),
]);
export type JobSearchOutput = z.infer<typeof jobSearchOutputSchema>;

/**
 * 岗位页面交互与探索入参契约 (getJobPageInputSchema)
 * 采用可辨识联合，支持 OPEN、OBSERVE、CLICK、FILL、SET_CHECKED 五类原子动作
 */
export const getJobPageInputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('EXTRACT'),
    pageRef: z.string().min(1),
    snapshotRef: z.string().min(1),
    mapping: jobExtractionSchema,
    nextPageSelector: z.string().max(1000).optional(),
    maxPages: z.number().int().min(1).max(100).default(20),
  }),
  z.object({
    action: z.literal('OPEN'),
    url: applicationUrlSchema,
    timeoutMs: z.number().int().min(1000).max(300000).default(30000),
  }),
  z.object({
    action: z.literal('OBSERVE'),
    pageRef: z.string().min(1),
  }),
  z.object({
    action: z.literal('CLICK'),
    pageRef: z.string().min(1),
    elementRef: z.string().min(1),
  }),
  z.object({
    action: z.literal('FILL'),
    pageRef: z.string().min(1),
    elementRef: z.string().min(1),
    value: z.string(),
  }),
  z.object({
    action: z.literal('SET_CHECKED'),
    pageRef: z.string().min(1),
    elementRef: z.string().min(1),
    checked: z.boolean(),
  }),
]);
export type GetJobPageInput = z.input<typeof getJobPageInputSchema>;

/**
 * 岗位页面交互与探索出参契约 (getJobPageOutputSchema)
 */
export const getJobPageOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('SUCCESS'),
    pageRef: z.string().min(1),
    url: applicationUrlSchema,
    snapshotRef: z.string().optional(),
    batch: jobBatchReceiptSchema.optional(),
    title: z.string(),
    elements: z.array(
      z.object({
        elementRef: z.string().min(1),
        role: z.string().min(1),
        label: z.string(),
        group: z.enum(['navigation', 'filter', 'job_item', 'content']).optional(), // 清晰的自然业务分组
        enabled: z.boolean(),
        value: z.string().optional(),
        checked: z.boolean().optional(),
        href: applicationUrlSchema.optional(), // 只有实际存在时才返回
        selector: z.string().optional(), // 工具观察到的 DOM 定位证据
      })
    ),
    text: z.string(), // 必要的页面正文、列表和提示文本摘要
    truncated: z.boolean(),
  }),
  z.object({
    status: z.literal('NEED_TAKEOVER'),
    reason: z.enum(['QR_LOGIN_REQUIRED', 'SLIDER_CAPTCHA', 'SMS_VERIFICATION', 'SECURITY_CHECK']),
    message: z.string(),
    takeoverUrl: applicationUrlSchema.optional(),
  }),
  z.object({
    status: z.literal('TIMED_OUT'),
    error: z.string(),
  }),
  z.object({
    status: z.literal('FAILED'),
    error: z.string(),
  }),
]);
export type GetJobPageOutput = z.infer<typeof getJobPageOutputSchema>;

/**
 * getJobPage 唯一函数签名契约 (方便 Tool Registry 与 Agent 工具调用直接接通，零别名)
 */
export type getJobPage = (input: GetJobPageInput) => Promise<GetJobPageOutput>;

export const exportJobsInputSchema = z.object({
  jobs: z.array(rawDiscoveredJobSchema).optional(),
  batchRefs: z.array(id).min(1).optional(),
  collectionStatus: z.enum(['PARTIAL', 'COMPLETE']).default('PARTIAL'),
  format: z.enum(['csv', 'json']).default('csv'),
  fileName: z.string().trim().min(1).max(255).optional(),
  exportDir: z.string().trim().min(1).optional(),
  outputPath: z.string().trim().min(1).optional(),
}).refine((value) => (value.jobs !== undefined) !== (value.batchRefs !== undefined),
  { message: 'jobs 与 batchRefs 必须且只能提供一种' });
export type ExportJobsInput = z.input<typeof exportJobsInputSchema>;

export const exportJobsOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('SUCCESS'),
    filePath: z.string().min(1),
    fileName: z.string().min(1),
    format: z.enum(['csv', 'json']),
    count: z.number().int().min(0),
    addedCount: z.number().int().nonnegative().optional(),
    company: z.string().optional(),
    collectionStatus: z.enum(['PARTIAL', 'COMPLETE']).optional(),
    batchRefs: z.array(id).optional(),
    content: z.string().optional(),
  }),
  z.object({
    status: z.literal('FAILED'),
    error: z.string().min(1),
  }),
]);
export type ExportJobsOutput = z.infer<typeof exportJobsOutputSchema>;

export type exportJobs = (input: ExportJobsInput) => Promise<ExportJobsOutput>;

/**
 * 网页搜索引擎检索结果项契约
 */
export const webSearchResultItemSchema = z.object({
  title: z.string().trim().min(1).max(500),
  url: applicationUrlSchema,
  snippet: z.string().trim().default(''),
  domainMatch: z.boolean().optional(),
  isJobHub: z.boolean().optional(),
});
export type WebSearchResultItem = z.infer<typeof webSearchResultItemSchema>;

/**
 * 网页搜索引擎检索入参契约
 * 增强领域参数：支持目标域名白名单、中介排除与大厅类型偏好
 */
export const webSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(10),
  siteDomains: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  excludeAggregators: z.boolean().default(false),
  portalType: z.enum(['general', 'job_hub', 'internship']).default('general'),
});
export type WebSearchInput = z.input<typeof webSearchInputSchema>;

/**
 * 网页搜索引擎检索出参契约
 */
export const webSearchOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('SUCCESS'),
    query: z.string().trim().min(1),
    results: z.array(webSearchResultItemSchema),
    total: z.number().int().min(0).optional(),
  }),
  z.object({
    status: z.literal('NEED_TAKEOVER'),
    reason: z.enum(['QR_LOGIN_REQUIRED', 'SLIDER_CAPTCHA', 'SMS_VERIFICATION', 'SECURITY_CHECK']),
    message: z.string(),
    takeoverUrl: applicationUrlSchema.optional(),
  }),
  z.object({
    status: z.literal('TIMED_OUT'),
    error: z.string().min(1),
  }),
  z.object({
    status: z.literal('FAILED'),
    error: z.string().min(1),
  }),
]);
export type WebSearchOutput = z.infer<typeof webSearchOutputSchema>;

/**
 * webSearch 唯一函数签名契约 (方便 Tool Registry 与 Agent 工具调用直接接通，零别名)
 */
export interface WebSearchOptions {
  companyStore?: CompanyStorePort;
}

export type webSearch = (input: WebSearchInput, options?: WebSearchOptions) => Promise<WebSearchOutput>;

