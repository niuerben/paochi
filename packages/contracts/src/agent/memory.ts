import { z } from 'zod';
import { id } from '../foundations/common.js';
import { preferenceSchema } from '../career/index.js';
import { companyDirectorySchema } from '../career/company.js';
import type { Task } from './runtime.js';

/**
 * 0. 系统后台默认常驻会话标识
 */
export const SYSTEM_BACKGROUND_SESSION_ID = '00000000-0000-0000-0000-000000000000';

/**
 * 1. 记忆状态快照契约 (MemoryState)
 * 专属于 Checkpoint 内部上下文压缩游标与摘要
 */
export const memoryStateSchema = z.object({
  summary: z.string(),
  through: z.number().int().nonnegative(),
});
export type MemoryState = z.infer<typeof memoryStateSchema>;

/**
 * 2. 已投排除条目契约 (NegativeExclusion)
 * 从 recommendations 提取的已投递 (ACHIEVED) 记录
 */
export const negativeExclusionSchema = z.object({
  id: id,
  jobId: id,
  company: z.string().min(1),
  title: z.string().optional(),
  status: z.literal('ACHIEVED'),
  reason: z.string().optional(),
});
export type NegativeExclusion = z.infer<typeof negativeExclusionSchema>;

/**
 * 3. 记忆重写入参契约 (MemoryRewriteInput)
 */
export const memoryRewriteInputSchema = z.object({
  preference: preferenceSchema,
  company: companyDirectorySchema,
  negativeExclusions: z.array(negativeExclusionSchema),
});
export type MemoryRewriteInput = z.infer<typeof memoryRewriteInputSchema>;

/**
 * 4. 记忆重写出参契约 (MemoryRewriteOutput)
 */
export const memoryRewriteOutputSchema = z.object({
  reason: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  dedupeKey: z.string().min(1),
});
export type MemoryRewriteOutput = z.infer<typeof memoryRewriteOutputSchema>;

/**
 * 5. 记忆任务生成器端口 (MemoryGeneratorPort)
 * 供 apps/server/src/scheduler/generator.ts 实现
 */
export interface MemoryGeneratorPort {
  rewriteDefaultSearchTask(input: MemoryRewriteInput): MemoryRewriteOutput;
  generateDefaultSearchTask(): Promise<Task>;
}
