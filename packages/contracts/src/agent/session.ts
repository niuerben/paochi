import { z } from 'zod';
import { base, subject } from '../foundations/common.js';

/**
 * 业务会话实体契约 (Session)
 * 记录会话标题、历史文本摘要 summary 与已压缩游标 summaryThrough
 */
export const sessionSchema = base.extend({
  subject,
  title: z.string(),
  summary: z.string(),
  summaryThrough: z.number().int().nonnegative(),
});
export type Session = z.infer<typeof sessionSchema>;
