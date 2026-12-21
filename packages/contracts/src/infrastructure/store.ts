import type { Task, TaskType, Run, Checkpoint, ToolExecution } from '../agent/runtime.js';
import type {
  Preference, PreferenceWeight, WeightAdjustment,
  Resume,
  Job,
  JobQuery,
  CompanyDirectory,
  CompanyDirectoryInput,
  CompanyRoleEvidence,
  CruiseState,
  Recommendation,
  RecommendationStatus,
} from '../career/index.js';
import type { Session } from '../agent/session.js';
import type { Message } from '../system/messages.js';
import type { JobBatch, JobExport } from './browser.js';
export type RuntimeWriteOwner = { runId: string; generation: number };

/** 科技公司权威招聘目录持久化与检索端口 */
export interface CompanyStorePort {
  recordCompanyRole?(item: CompanyRoleEvidence): void;
  listCompanyRoles?(): CompanyRoleEvidence[];
  getCruiseState?(owner: string, role: string): CruiseState[];
  saveCruiseState?(owner: string, state: CruiseState): void;
  /** 根据企业名称或别名精准/别名召回企业招聘门户 */
  lookupCompany(nameOrAlias: string): Promise<CompanyDirectory | undefined>;
  /** 注册或幂等更新企业招聘门户 */
  registerCompany(company: CompanyDirectoryInput): Promise<CompanyDirectory>;
  /** 列出企业目录条目 */
  listCompanies(limit?: number): Promise<CompanyDirectory[]>;
  /** 获取最久未探测或从未探测的企业用于后台轮询 */
  getNextCompanyToSearch?(): Promise<CompanyDirectory | undefined>;
}

/** 结构化岗位库持久化与直达投递召回端口 */
export interface JobStorePort {
  /** 幂等保存或更新岗位 */
  upsertJob(job: Job): Promise<void>;
  /** 多维检索召回候选岗位 */
  recallJobs(query: JobQuery): Promise<Job[]>;
  /** 按主键获取岗位详情 */
  getJobById(id: string): Promise<Job | undefined>;
}

/** 岗位推荐结果持久化与状态更新端口 */
export interface RecommendationStorePort {
  /** 批量保存岗位推荐结果 */
  saveRecommendations(recommendations: Recommendation[]): Promise<void>;
  /** 查询推荐结果列表 */
  listRecommendations(options?: { status?: RecommendationStatus; limit?: number; includeDismissed?: boolean }): Promise<Recommendation[]>;
  /** 更新推荐状态 (如标记为 ACHIEVED) */
  updateRecommendationStatus(id: string, status: RecommendationStatus): Promise<void>;
}

/** 岗位批次与 Task 同库，引用必须按 taskId 隔离。 */
export interface JobBatchStorePort {
  saveJobBatch(batch: JobBatch, owner?: RuntimeWriteOwner): Promise<void>;
  getJobBatch(taskId: string, batchRef: string): Promise<JobBatch | undefined>;
  getJobBatches(taskId: string, company: string): Promise<JobBatch[]>;
  getJobExport(filePath: string): Promise<JobExport | undefined>;
  saveJobExport(record: JobExport, owner?: RuntimeWriteOwner): Promise<void>;
}

export interface RuntimeStorePort {
  /** 创建并入队新任务 (供调度器空闲生成、级联触发及 create_task 工具使用) */
  createTask(input: {
    sessionId: string;
    type: TaskType;
    priority?: number;
    subject?: string;
    reason: string;
    payload?: Record<string, unknown>;
    dedupeKey?: string;
  }): Promise<Task>;

  /** 认领指定任务，创建对应 Run 快照并锁定租约 */
  claimTask(taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }>;

  /** 按任务类型从队列认领下一个待处理任务 (供调度器轮询出队) */
  claimNextTask(types: TaskType[], leaseDurationMs: number): Promise<{ task: Task; run: Run } | undefined>;

  /** 查询队列待办任务数量 */
  getQueueDepth(types: TaskType[]): Promise<number>;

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

  /** 原子提交任务状态与 Run 执行度量，释放租约 */
  commitTask(
    taskId: string,
    runId: string,
    status: Task['status'],
    options?: {
      checkpoint?: Checkpoint;
      followupTask?: Parameters<RuntimeStorePort['createTask']>[0];
      expectedGeneration?: number;
      error?: string;
      runUpdates?: Partial<Pick<Run, 'modelCalls' | 'toolCalls' | 'finishedAt' | 'durationMs' | 'error'>>;
    },
  ): Promise<void>;
}

/** 个人偏好持久化端口 */
export interface PreferenceStorePort {
  listPreferenceWeights?(userId?: string): Promise<PreferenceWeight[]>;
  adjustPreferenceWeights?(userId: string | WeightAdjustment[], items?: WeightAdjustment[]): Promise<PreferenceWeight[]>;
  getLatestPreference(): Promise<Preference | undefined>;
  savePreference(preference: Preference): Promise<void>;
}

/** 个人简历持久化端口 */
export interface ResumeStorePort {
  getLatestResume(): Promise<Resume | undefined>;
  saveResume(resume: Resume): Promise<void>;
}

/** 业务快照数据提供端口 (用于上下文装配与版本校验) */
export interface SnapshotStorePort {
  /** 获取最新动态偏好提示词 */
  getLatestPreference(): Promise<Preference | undefined>;

  /** 获取最新客观个人简历 */
  getLatestResume(): Promise<Resume | undefined>;

  /** 获取会话元数据 */
  getSession(sessionId: string): Promise<Session | undefined>;

  /** 获取历史会话消息 */
  getMessages(sessionId: string, limit?: number): Promise<Message[]>;
}
