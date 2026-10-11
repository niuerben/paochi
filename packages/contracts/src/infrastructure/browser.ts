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
export type JobSearchInput = z.infer<typeof jobSearchInputSchema>;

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
 * 网络请求窃听入参契约
 * 监听目标 URL 导航或交互过程中匹配的 XHR/Fetch 请求
 */
export const networkInterceptionInputSchema = z.object({
  targetUrl: applicationUrlSchema,
  urlPattern: z.string().min(1), // 正则或路径关键字，如 '/api/post/list' 或 '/wapi/zpgeek/job/list.json'
  method: z.enum(['GET', 'POST']).default('GET'),
  timeoutMs: z.number().int().min(1000).max(60000).default(15000),
  postExtractAction: z.enum(['WAIT_ONLY', 'SCROLL_DOWN']).default('WAIT_ONLY'),
  headless: z.boolean().default(true),
  channel: z.enum(['chrome', 'msedge', 'chromium']).default('chrome'),
});
export type NetworkInterceptionInput = z.infer<typeof networkInterceptionInputSchema>;

/**
 * 网络窃听提取结果契约
 */
export const networkInterceptionOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('SUCCESS'),
    interceptedUrl: z.string().url(),
    httpStatus: z.number().int(),
    payload: z.unknown(), // 捕获到的原始结构化响应体 (JSON)
  }),
  z.object({
    status: z.literal('NEED_TAKEOVER'),
    reason: z.enum(['QR_LOGIN_REQUIRED', 'SLIDER_CAPTCHA', 'SMS_VERIFICATION', 'SECURITY_CHECK']),
    message: z.string(),
    takeoverUrl: z.string().optional(),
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
export type NetworkInterceptionOutput = z.infer<typeof networkInterceptionOutputSchema>;

/**
 * 浏览器岗位搜索端口契约 (JobSearchPort)
 * 由 infrastructure 层实现，暴露给上层调用
 */
export interface JobSearchPort {
  /** 高层复合搜索接口 */
  searchJobs(input: JobSearchInput): Promise<JobSearchOutput>;

  /** 底层网络请求窃听外部函数：在加载或交互 SPA 页面时精确截获目标 API 的结构化响应 */
  interceptNetworkJobs(input: NetworkInterceptionInput): Promise<NetworkInterceptionOutput>;
}

