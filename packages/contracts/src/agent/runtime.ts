import { z } from 'zod';
import { base, date, id, subject } from '../foundations/common.js';
import type { RuntimeStorePort, JobBatchStorePort, JobStorePort, CompanyStorePort } from '../infrastructure/store.js';
import type { ModelPort } from '../infrastructure/model.js';
import type { ToolRegistryPort } from './tools.js';
export type { RuntimeStorePort, CompanyStorePort } from '../infrastructure/store.js';
export type { ModelPort } from '../infrastructure/model.js';
export type { ToolRegistryPort } from './tools.js';

/**
 * 0. 运行时任务类型枚举 (TaskType)
 * 当前类型支持前台主控任务、后台职位搜索与推荐重排任务，后续按需拓展
 */
export const taskTypeSchema = z.enum(['MAIN', 'SEARCH_JOB', 'RECOMMEND_JOB']);
export type TaskType = z.infer<typeof taskTypeSchema>;

/**
 * 1. 运行时长任务实体契约 (Task)
 * 记录任务目标、任务类型、当前代次 (generation)、租约心跳 (leaseUntil) 与检查点索引
 */
export const taskSchema = base.extend({
  sessionId: id,
  type: taskTypeSchema,
  priority: z.number().int().default(0).optional(),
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
export type Task = z.infer<typeof taskSchema>;

/**
 * 2. 运行时单次执行轨迹实体契约 (Run)
 * 仅记录执行上下文与度量开销，不包含状态机
 */
export const runSchema = base.extend({
  taskId: id,
  sessionId: id,
  parentRunId: id.optional(),
  generation: z.number(),
  modelCalls: z.number(),
  toolCalls: z.number(),
  durationMs: z.number().optional(),
  startedAt: date.optional(),
  finishedAt: date.optional(),
  error: z.string().optional(),
});
export type Run = z.infer<typeof runSchema>;

/**
 * 3. 运行态大模型底层协议消息 (ModelMessage)
 * 专属于 Checkpoint 运行态与 Function Call 协议交互，系统无独立仓储
 */
export const modelMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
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
export type ModelMessage = z.infer<typeof modelMessageSchema>;

/**
 * 4. 运行时崩溃恢复检查点实体契约 (Checkpoint)
 * 记录当前任务阶段指针 (phase)、消息历史、装配上下文与待执行工具
 */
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
export type Checkpoint = z.infer<typeof checkpointSchema>;

/**
 * 5. 运行时工具执行回执实体契约 (ToolExecution)
 * 记录工具调用的输入哈希与执行结果，用于崩溃恢复时的幂等重放
 */
export const toolExecutionSchema = base.extend({
  taskId: id,
  callId: z.string(),
  name: z.string(),
  inputHash: z.string(),
  result: z.unknown(),
});
export type ToolExecution = z.infer<typeof toolExecutionSchema>;

/**
 * 6. 运行时模型调用配额与消耗实体契约 (Usage)
 */
export const usageSchema = base.extend({
  runId: id,
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  attempt: z.number(),
  failed: z.boolean(),
});
export type Usage = z.infer<typeof usageSchema>;

/**
 * 7. 核心操作输入/输出契约 (claim, run, resume)
 */
export const claimInputSchema = z.object({
  taskId: id,
});
export type ClaimInput = z.infer<typeof claimInputSchema>;

export const claimOutputSchema = z.object({
  task: taskSchema,
  run: runSchema,
});
export type ClaimOutput = z.infer<typeof claimOutputSchema>;

export const runInputSchema = z.object({
  runId: id,
});
export type RunInput = z.infer<typeof runInputSchema>;

export const runOutputSchema = z.object({
  status: z.enum(['INTERRUPTED', 'QUEUED', 'RUNNING', 'WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED']),
  run: runSchema,
  checkpoint: checkpointSchema.optional(),
});
export type RunOutput = z.infer<typeof runOutputSchema>;

export const resumeInputSchema = z.object({
  taskId: id,
});
export type ResumeInput = z.infer<typeof resumeInputSchema>;

export const resumeOutputSchema = z.object({
  task: taskSchema,
  run: runSchema,
});
export type ResumeOutput = z.infer<typeof resumeOutputSchema>;

/**
 * 8. Runtime 外部依赖抽象端口契约 (Ports)
 * 注：RuntimeStorePort 已移至 ../infrastructure/store.js
 *     ModelPort 已移至 ../infrastructure/model.js
 *     ToolRegistryPort 已移至 ./tools.js
 */

export const runtimePolicy = {
  defaultLeaseMs: 30_000,
  maxRunDurationMs: 90_000,
  maxModelCalls: 5,
  maxToolCalls: 8,
  heartbeatIntervalMs: 10_000,
};

export type RuntimePolicy = typeof runtimePolicy;

export interface AgentRuntimeDependencies {
  store: RuntimeStorePort;
  jobBatchStore?: JobBatchStorePort;
  jobStore?: JobStorePort;
  companyStore?: CompanyStorePort;
  model: Pick<ModelPort, 'callModel'> | ModelPort;
  tools?: ToolRegistryPort;
  runtimePolicy?: Partial<RuntimePolicy>;
}

export interface AgentRuntime {
  new (deps: AgentRuntimeDependencies): AgentRuntime;
  claim(taskId: string): Promise<ClaimOutput>;
  run(runId: string): Promise<RunOutput>;
  resume(taskId: string): Promise<ResumeOutput>;
  readonly runtimePolicy: RuntimePolicy;
}

/**
 * 9. 智能体矩阵独立接口契约 (Matrix Agents)
 * 由 packages/agent/src/runtime.ts 分别导出具体实现类
 */
export interface MainAgent extends AgentRuntime {}
export interface SearchAgent extends AgentRuntime {}
export interface RecommendAgent extends AgentRuntime {}

export type claim = (taskId: string) => Promise<ClaimOutput>;
export type run = (runId: string) => Promise<RunOutput>;
export type resume = (taskId: string) => Promise<ResumeOutput>;
