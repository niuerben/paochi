import type { Task, Run, Checkpoint, ToolExecution } from '../agent/runtime.js';
import type { Profile, Evidence } from '../career/index.js';
import type { Session } from '../agent/session.js';
import type { Message } from '../system/messages.js';
import type { JobBatch, JobExport } from './browser.js';
export type RuntimeWriteOwner = { runId: string; generation: number };

/** 岗位批次与 Task 同库，引用必须按 taskId 隔离。 */
export interface JobBatchStorePort {
  saveJobBatch(batch: JobBatch, owner?: RuntimeWriteOwner): Promise<void>;
  getJobBatch(taskId: string, batchRef: string): Promise<JobBatch | undefined>;
  getJobBatches(taskId: string, company: string): Promise<JobBatch[]>;
  getJobExport(filePath: string): Promise<JobExport | undefined>;
  saveJobExport(record: JobExport, owner?: RuntimeWriteOwner): Promise<void>;
}

export interface RuntimeStorePort {
  /** 认领任务，创建对应 Run 并锁定租约 */
  claimTask(taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }>;

  /** 续租任务，顺延租约时间 */
  renewLease(taskId: string, runId: string, leaseDurationMs: number): Promise<void>;

  /** 查询任务 */
  getTask(taskId: string): Promise<Task | undefined>;

  /** 查询 Run */
  getRun(runId: string): Promise<Run | undefined>;

  /** 获取任务最新的 Run */
  getLatestRun(taskId: string): Promise<Run | undefined>;

  /** 保存检查点 */
  saveCheckpoint(checkpoint: Checkpoint): Promise<void>;

  /** 获取任务最新检查点 */
  getLatestCheckpoint(taskId: string): Promise<Checkpoint | undefined>;

  /** 查询工具执行回执 */
  getToolExecution(taskId: string, callId: string): Promise<ToolExecution | undefined>;

  /** 保存工具执行回执 */
  saveToolExecution(execution: ToolExecution, owner?: RuntimeWriteOwner): Promise<void>;

  /** 原子提交任务与 Run 状态，释放租约 (支持同事务原子提交四项: checkpoint, taskStatus, runStatus, releaseLease) */
  commitTask(
    taskId: string,
    runId: string,
    status: Task['status'],
    options?: {
      checkpoint?: Checkpoint;
      expectedGeneration?: number;
      error?: string;
      runUpdates?: Partial<Pick<Run, 'modelCalls' | 'toolCalls' | 'finishedAt' | 'error'>>;
    },
  ): Promise<void>;
}

/** 业务快照数据提供端口 (用于上下文装配与版本校验) */
export interface SnapshotStorePort {
  /** 获取最新画像 */
  getProfile(profileId: string): Promise<Profile | undefined>;

  /** 获取有效证据列表 */
  getEvidences(profileId: string): Promise<Evidence[]>;

  /** 获取会话元数据 */
  getSession(sessionId: string): Promise<Session | undefined>;

  /** 获取历史会话消息 */
  getMessages(sessionId: string, limit?: number): Promise<Message[]>;
}
