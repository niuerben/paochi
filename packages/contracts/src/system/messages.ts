import { z } from 'zod';
import { base, id } from '../foundations/common.js';

/**
 * 持久化消息实体契约 (Message DTO)
 * 用于 SQLite 数据库持久化存储与前端用户界面展示
 * 不包含大模型底层的 tool_calls / Function Call 协议细节
 */
export const messageSchema = base.extend({
  sessionId: id,
  runtimeType: z.enum(['paochi', 'codex']).optional(),
  modelLabel: z.string().optional(),
  codexThreadId: z.string().optional(),
  role: z.enum(['user', 'assistant', 'tool']),
  text: z.string().max(50000),
  taskId: id.optional(),
});

export type Message = z.infer<typeof messageSchema>;
