import { z } from 'zod';
import { applicationUrlSchema } from '../career/sources.js';

/**
 * 原始网页搜索/抓取到的候选岗位数据契约
 */
export const rawDiscoveredJobSchema = z.object({
  platformJobId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  company: z.string().trim().max(200),
  location: z.string().trim().optional(),
  salary: z.string().trim().optional(),
  url: applicationUrlSchema.optional(),
  rawSnippet: z.string().trim().optional(),
});
export type RawDiscoveredJob = z.infer<typeof rawDiscoveredJobSchema>;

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
  jobs: z.array(rawDiscoveredJobSchema),
  format: z.enum(['csv', 'json']).default('csv'),
  fileName: z.string().trim().min(1).max(255).optional(),
  exportDir: z.string().trim().min(1).optional(),
  outputPath: z.string().trim().min(1).optional(),
});
export type ExportJobsInput = z.input<typeof exportJobsInputSchema>;

export const exportJobsOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('SUCCESS'),
    filePath: z.string().min(1),
    fileName: z.string().min(1),
    format: z.enum(['csv', 'json']),
    count: z.number().int().min(0),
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
});
export type WebSearchResultItem = z.infer<typeof webSearchResultItemSchema>;

/**
 * 网页搜索引擎检索入参契约
 */
export const webSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(10),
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
export type webSearch = (input: WebSearchInput) => Promise<WebSearchOutput>;

