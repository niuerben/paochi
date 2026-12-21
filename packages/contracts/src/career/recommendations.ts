import { z } from 'zod';
import { base, id } from '../foundations/common.js';

/**
 * 推荐候选岗位状态枚举
 * PENDING: 待阅推荐
 * VIEWED: 用户已阅或划走
 * ACHIEVED: 用户已经投了简历 (达成投递动作)
 */
export const recommendationStatusSchema = z.enum([
  'PENDING',
  'VIEWED',
  'ACHIEVED',
  'DISMISSED',
]);
export type RecommendationStatus = z.infer<typeof recommendationStatusSchema>;

/**
 * 推荐实体契约 (Recommendation)
 */
export const recommendationSchema = base.extend({
  jobId: id,
  taskId: id.optional(),
  score: z.number().min(0).max(100),
  reason: z.string().trim().min(1),
  status: recommendationStatusSchema.default('PENDING'),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

export const recommendationInputSchema = z.object({
  jobId: id,
  taskId: id.optional(),
  score: z.number().min(0).max(100),
  reason: z.string().trim().min(1),
  status: recommendationStatusSchema.optional().default('PENDING'),
});
export type RecommendationInput = z.infer<typeof recommendationInputSchema>;
