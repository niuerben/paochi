import { z } from 'zod';
import { base, date, id, subject, workflow } from '../foundations/common.js';

export const sessionSchema = base.extend({
  subject,
  title: z.string(),
  summary: z.string(),
  summaryThrough: z.number().int().nonnegative(),
});

export { messageSchema, type Message } from '../system/messages.js';

export const taskSchema = base.extend({
  sessionId: id,
  workflow,
  subject,
  reason: z.string(),
  payload: z.record(z.string(), z.unknown()),
  dedupeKey: z.string(),
  status: z.enum(['QUEUED', 'RUNNING', 'WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED']),
  generation: z.number().int(),
  attempts: z.number().int(),
  leaseUntil: date.optional(),
  lastRunId: id.optional(),
  checkpointId: id.optional(),
  error: z.string().optional(),
});

export const runSchema = base.extend({
  taskId: id,
  sessionId: id,
  parentRunId: id.optional(),
  generation: z.number(),
  status: z.enum(['RUNNING', 'SUCCEEDED', 'WAITING_INPUT', 'FAILED', 'CANCELLED', 'INTERRUPTED']),
  modelCalls: z.number(),
  toolCalls: z.number(),
  finishedAt: date.optional(),
  error: z.string().optional(),
});

export const modelMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']),
  content: z.string().nullable(),
  tool_calls: z
    .array(
      z.object({
        id: z.string(),
        type: z.literal('function'),
        function: z.object({ name: z.string(), arguments: z.string() }),
      }),
    )
    .optional(),
  tool_call_id: z.string().optional(),
});

export const checkpointSchema = base.extend({
  taskId: id,
  runId: id,
  messages: z.array(modelMessageSchema),
  context: z.string(),
  profileVersion: z.number(),
  phase: z.enum(['MODEL', 'TOOLS', 'WAITING_INPUT', 'DONE']),
  modelCalls: z.number(),
  toolCalls: z.number(),
  pendingCalls: z
    .array(z.object({ id: z.string(), name: z.string(), input: z.unknown() }))
    .default([]),
});

export const toolExecutionSchema = base.extend({
  taskId: id,
  callId: z.string(),
  name: z.string(),
  inputHash: z.string(),
  result: z.unknown(),
});

export const usageSchema = base.extend({
  runId: id,
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  attempt: z.number(),
  failed: z.boolean(),
});

export type Session = z.infer<typeof sessionSchema>;
export type Message = z.infer<typeof messageSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Run = z.infer<typeof runSchema>;
export type ModelMessage = z.infer<typeof modelMessageSchema>;
export type Checkpoint = z.infer<typeof checkpointSchema>;
export type ToolExecution = z.infer<typeof toolExecutionSchema>;
export type Usage = z.infer<typeof usageSchema>;

