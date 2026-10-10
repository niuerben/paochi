import { z } from 'zod';
import { taskSchema } from './runtime.js';
import { sessionSchema } from './session.js';
import { profileSchema, evidenceSchema } from '../career/index.js';
import { messageSchema } from '../system/messages.js';

/**
 * 上下文装配引擎入参契约 (ContextInput)
 */
export const contextInputSchema = z.object({
  task: taskSchema,
  profile: profileSchema,
  evidences: z.array(evidenceSchema),
  messages: z.array(messageSchema),
  session: sessionSchema,
});
export type ContextInput = z.infer<typeof contextInputSchema>;

/**
 * 上下文装配引擎出参契约 (ContextOutput)
 * context: 组装生成的大模型上下文提示词文本
 * profileVersion: 当前生效的求职画像实体版本号
 */
export const contextOutputSchema = z.object({
  context: z.string(),
  profileVersion: z.number().int().positive(),
});
export type ContextOutput = z.infer<typeof contextOutputSchema>;

/**
 * buildContext 唯一函数签名契约 (严守零别名政策)
 */
export type buildContext = (input: ContextInput) => ContextOutput;
