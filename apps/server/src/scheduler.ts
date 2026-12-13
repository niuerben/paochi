import { chromium } from 'playwright-core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJobDetail } from '../../../packages/infrastructure/src/browser.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  SYSTEM_BACKGROUND_SESSION_ID,
  memoryRewriteInputSchema,
  memoryRewriteOutputSchema,
  exportJobsInputSchema,
  exportJobsOutputSchema,
  jobSchema,
  type Job,
  type Checkpoint,
  type RawDiscoveredJob,
  type MemoryGeneratorPort,
  type MemoryRewriteInput,
  type MemoryRewriteOutput,
  type Task,
  type Preference,
  type NegativeExclusion,
  type ModelPort,
  type RuntimeStorePort,
  type CompanyStorePort,
  type RecommendationStorePort,
  type JobStorePort,
  type JobBatchStorePort,
  type ClaimOutput,
  type AgentRuntimeDependencies,
} from '@paochi/contracts';
import { SearchAgent, RecommendAgent, MainAgent, type AgentRuntime } from '../../../packages/agent/src/runtime.js';
import type { SqliteStore } from '../../../packages/infrastructure/src/store.js';

/**
 * 默认任务生成器：基于 SQLite 事实层、反馈层生成记忆 Rewrite 搜索任务
 */
export class DefaultTaskGenerator implements MemoryGeneratorPort {
  private readonly store: SqliteStore;

  constructor(deps: { store: SqliteStore } | SqliteStore) {
    this.store = (deps && 'store' in deps) ? deps.store : (deps as SqliteStore);
  }

  rewriteDefaultSearchTask(input: MemoryRewriteInput): MemoryRewriteOutput {
    const validated = memoryRewriteInputSchema.parse(input);
    const { preference, company, negativeExclusions } = validated;

    // 1. 提炼偏好提示词
    const preferenceHint = preference.promptText.trim();
    const keywords: string[] = preferenceHint ? [preferenceHint.slice(0, 100)] : [];

    // 2. 组装自然语言 reason
    let reason = `针对${company.name}官方招聘门户探索岗位；`;
    if (preferenceHint) {
      reason += `遵循求职偏好：[${preferenceHint.slice(0, 200)}]；`;
    }
    if (negativeExclusions.length > 0) {
      const excludedTitles = negativeExclusions
        .map((e) => e.title || e.jobId)
        .filter(Boolean);
      reason += `严格排除已投递岗位：[${excludedTitles.join(', ')}]；`;
    }

    // 3. 组装结构化 payload
    const urls = [
      company.campusUrl,
      company.socialUrl,
      company.internshipUrl,
      company.atsUrl,
    ].filter(Boolean);

    const payload: Record<string, unknown> = {
      company: company.name,
      keywords,
      urls,
      excludeJobIds: negativeExclusions.map((e) => e.jobId),
    };

    const dedupeKey = `default_search_${company.id}_${new Date().toISOString().slice(0, 10)}`;

    return memoryRewriteOutputSchema.parse({
      reason,
      payload,
      dedupeKey,
    });
  }

  async generateDefaultSearchTask(target?: import('@paochi/contracts').CompanyDirectory, userId?: string): Promise<Task> {
    // 1. 获取最久未探测企业
    const company = target ?? (await this.store.getNextCompanyToSearch?.()) ?? (await this.store.listCompanies(1))[0];
    if (!company) {
      throw new Error('NO_VERIFIED_COMPANY_FOUND');
    }

    // 2. 获取动态偏好提示词
    const preference = await this.store.getLatestPreference?.();
    const defaultPreference: Preference = preference ?? {
      id: randomUUID(),
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      promptText: '默认求职偏好',
    };

    // 3. 提取已投递排除记忆 (ACHIEVED)
    const achieved = await this.store.listRecommendations({ status: 'ACHIEVED' });

    const negativeExclusions: NegativeExclusion[] = [];
    for (const rec of achieved) {
      const job = await this.store.getJobById(rec.jobId);
      negativeExclusions.push({
        id: rec.id,
        jobId: rec.jobId,
        company: job?.company || company.name,
        title: job?.title,
        status: 'ACHIEVED',
        reason: rec.reason,
      });
    }

    // 4. 重写记忆并组装任务
    const rewrite = this.rewriteDefaultSearchTask({
      preference: defaultPreference,
      company,
      negativeExclusions,
    });

    const task = await this.store.createTask({
      sessionId: SYSTEM_BACKGROUND_SESSION_ID,
      type: 'SEARCH_JOB',
      reason: rewrite.reason,
      payload: userId ? { ...rewrite.payload, urls: [...new Set(rewrite.payload.urls as string[])], cruise: true, ownerKey: createHash('sha256').update(userId).digest('hex'), scannedCompanies: [company.name],
        outputDir: join(tmpdir(), 'paochi-exports', randomUUID()) } : rewrite.payload,
      dedupeKey: `${rewrite.dedupeKey}_${randomUUID().slice(0, 8)}`,
    });

    return task;
  }
}

export interface BackgroundSchedulerOptions {
  store: RuntimeStorePort & CompanyStorePort & RecommendationStorePort & JobStorePort & JobBatchStorePort;
  model: AgentRuntimeDependencies['model'];
  idleTimeoutMs?: number;
  pollIntervalMs?: number;
  generator?: Pick<DefaultTaskGenerator, 'generateDefaultSearchTask'>;
  createSearchAgent?: (deps: AgentRuntimeDependencies) => AgentRuntime;
  createRecommendAgent?: (deps: AgentRuntimeDependencies) => AgentRuntime;
}

/**
 * 后台调度器：监听 backgroundQueue，处理 SEARCH_JOB / RECOMMEND_JOB，60s 空闲自动搜与级联编排
 */
export class BackgroundScheduler {
  private readonly store: BackgroundSchedulerOptions['store'];
  private readonly model: AgentRuntimeDependencies['model'];
  private readonly idleTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly generator: Pick<DefaultTaskGenerator, 'generateDefaultSearchTask'>;
  private readonly createSearchAgent: (deps: AgentRuntimeDependencies) => AgentRuntime;
  private readonly createRecommendAgent: (deps: AgentRuntimeDependencies) => AgentRuntime;

  private timer?: ReturnType<typeof setInterval>;
  private idleSince: number | null = null;
  private running = false;

  constructor(options: BackgroundSchedulerOptions) {
    this.store = options.store;
    this.model = options.model;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.generator = options.generator ?? new DefaultTaskGenerator({ store: this.store as unknown as SqliteStore });
    this.createSearchAgent = options.createSearchAgent ?? ((deps) => new SearchAgent({
      ...deps,
      jobBatchStore: this.store as unknown as JobBatchStorePort,
    }));
    this.createRecommendAgent = options.createRecommendAgent ?? ((deps) => new RecommendAgent(deps));
  }

  start(): void {
    if (this.timer) return;
    if (this.idleSince === null) {
      this.idleSince = Date.now();
    }
    this.timer = setInterval(() => {
      this.step().catch((err) => {
        console.error('[BackgroundScheduler] step error:', err);
      });
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    while (this.running) await new Promise(resolve => setTimeout(resolve, 10));
    this.idleSince = null;
  }

  async step(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const claimed = await this.store.claimNextTask(
        ['SEARCH_JOB', 'RECOMMEND_JOB'],
        30_000,
      );

      if (claimed) {
        this.idleSince = null;
        const { task, run } = claimed;

        if (task.type === 'SEARCH_JOB') {
          const company = typeof task.payload.company === 'string' ? task.payload.company : undefined;
          const followupTask: Parameters<RuntimeStorePort['createTask']>[0] = {
            sessionId: task.sessionId, type: 'RECOMMEND_JOB',
            reason: `为 ${company ?? '目标企业'} 新发现岗位执行智能推荐打分；原始目标：${task.reason}`,
            payload: { ...task.payload, sourceTaskId: task.id }, dedupeKey: `recommend_cascade_${task.id}`,
          };
          // 在运行时提交成功的同一事务内入队；其他仓储操作仍委托原实例。
          const store = new Proxy(this.store, {
            get: (target, key) => {
              if (key === 'commitTask') return async (taskId: string, runId: string, status: Task['status'],
                options: Parameters<RuntimeStorePort['commitTask']>[3]) => {
                const commit = target.commitTask as SqliteStore['commitTask'];
                const missing: string[] = [];
                const discoveredJobs = status === 'SUCCEEDED' || task.payload.cruise && ['FAILED', 'QUEUED'].includes(status)
                  ? await this.exportedJobs(task, options?.checkpoint, missing) : [];
                if (task.payload.cruise && (missing.length || status === 'SUCCEEDED' && !discoveredJobs.length)) {
                  return commit.call(target, taskId, runId, 'FAILED', {
                    ...options, discoveredJobs, error: missing.length ? '详情未能核实：' + missing.join('、').slice(0, 350) : '缺少真实岗位回执',
                  });
                }
                if (task.payload.cruise && status === 'SUCCEEDED') {
                  followupTask.payload = { ...followupTask.payload, jobIds: discoveredJobs.map(j => j.id) };
                }
                return commit.call(target, taskId, runId, status, {
                  ...options, ...(status === 'SUCCEEDED' ? { followupTask, discoveredJobs } : discoveredJobs.length ? { discoveredJobs } : {}),
                });
              };
              const value = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          const agent = this.createSearchAgent({
            store,
            model: this.model,
            jobStore: this.store, companyStore: this.store, jobBatchStore: this.store,
          });
          await agent.run(run.id);
        } else if (task.type === 'RECOMMEND_JOB') {
          const agent = this.createRecommendAgent({
            store: this.store,
            model: this.model,
          });
          await agent.run(run.id);
        }
      } else {
        // 队列空闲
        const now = Date.now();
        if (this.idleSince === null) {
          this.idleSince = now;
        } else if (now - this.idleSince >= this.idleTimeoutMs) {
          // 空闲超时，自动生成默认搜索任务
          await this.generator.generateDefaultSearchTask();
          this.idleSince = now;
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async exportedJobs(task: Task, checkpoint?: Checkpoint, missing: string[] = []): Promise<Job[]> {
    const links: Array<{ label: string; href: string; source: string }> = [];
    const exports = new Map<string, { jobs: RawDiscoveredJob[]; sourceUrl?: string }[]>();
    for (const message of checkpoint?.messages ?? []) for (const call of message.tool_calls ?? []) {
      if (task.payload.cruise && call.function.name === 'getJobPage') {
        const execution = await this.store.getToolExecution(task.id, call.id);
        const result = execution?.result as { url?: string; elements?: { label: string; href?: string }[] } | undefined;
        for (const element of result?.elements ?? []) {
          if (element.href && result?.url && element.href !== result.url) {
            links.push({ label: element.label.replace(/\s/g, ''), href: element.href, source: result.url });
          }
        }
      }
      if (call.function.name !== 'exportJobs') continue;
      const receipt = await this.store.getToolExecution(task.id, call.id);
      if (!receipt || receipt.taskId !== task.id || receipt.callId !== call.id || receipt.name !== 'exportJobs') continue;
      const output = exportJobsOutputSchema.safeParse(receipt.result);
      if (!output.success || output.data.status !== 'SUCCESS' || output.data.count === 0) continue;
      const input = exportJobsInputSchema.parse(JSON.parse(call.function.arguments));
      const rows: { jobs: RawDiscoveredJob[]; sourceUrl?: string }[] = [];
      if (output.data.batchRefs?.length) {
        for (const ref of output.data.batchRefs) {
          const batch = await this.store.getJobBatch(task.id, ref);
          if (!batch) throw new Error('JOB_BATCH_NOT_FOUND');
          rows.push({ jobs: batch.jobs, sourceUrl: batch.sourceUrl });
        }
      } else if (input.jobs) rows.push({ jobs: input.jobs });
      exports.set(output.data.filePath, rows);
    }
    const now = new Date().toISOString();
    const jobs = new Map<string, Job>();
    for (const rows of exports.values()) for (const { jobs: rawJobs, sourceUrl } of rows) for (const raw of rawJobs) {
      const matching = new Set(links.filter(e => e.source === sourceUrl && e.label.startsWith(raw.title.replace(/\s/g, ''))).map(e => e.href));
      const detailUrl = raw.url ?? (matching.size === 1 ? [...matching][0] : undefined);
      const identity = JSON.stringify([...(task.payload.cruise ? [task.payload.ownerKey] : []), raw.company,
        task.payload.cruise ? detailUrl ?? raw.platformJobId ?? raw.title : raw.platformJobId ?? detailUrl ?? raw.title]);
      const hex = createHash('sha256').update(identity).digest('hex');
      const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      jobs.set(id, jobSchema.parse({ id, version: 1, createdAt: now, updatedAt: now,
        title: raw.title, company: raw.company, platformJobId: raw.platformJobId ?? detailUrl?.match(/\/position\/(\d+)\/detail/)?.[1],
        detailUrl, locations: raw.location ? [raw.location] : [],
        salary: raw.salary ? { status: 'known', value: raw.salary } : undefined,
        text: raw.rawSnippet || raw.title, sourceId: 'search', sourceKey: sourceUrl ?? raw.url ?? task.id,
        contentHash: createHash('sha256').update(JSON.stringify(raw)).digest('hex'),
      }));
    }
    const collected = [...jobs.values()];
    if (task.payload.cruise && collected.length) {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      const heartbeat = setInterval(() => {
        void this.store.renewLease(task.id, task.lastRunId!, 30000).catch(() => {});
      }, 8000);
      try {
        const context = await browser.newContext();
        for (let i = 0; i < collected.length; i += 3) {
          await Promise.all(collected.slice(i, i + 3).map(async job => {
            const previous = await this.store.getJobById(job.id);
            if (previous?.detailUrl && previous.detailUrl === job.detailUrl && previous.updatedAt >= task.createdAt) {
              Object.assign(job, previous);
              return;
            }
            if (!job.detailUrl) {
              if (!/职责|职位描述/.test(job.text) || !/要求|资格/.test(job.text)) missing.push(job.title);
              return;
            }
            const detail = await readJobDetail(context, job.detailUrl, job.title)
              .catch(() => readJobDetail(context, job.detailUrl!, job.title)).catch(() => undefined);
            if (!detail) {
              missing.push(job.title);
              return;
            }
            job.text = detail.text;
            if (detail.closed) job.status = 'CLOSED';
          }));
        }
      } finally {
        clearInterval(heartbeat);
        await browser.close();
      }
    }
    return collected.filter(job => !missing.includes(job.title));
  }
}

export interface MainSchedulerOptions {
  store: RuntimeStorePort & JobStorePort;
  model: AgentRuntimeDependencies['model'];
  pollIntervalMs?: number;
}

/**
 * 前台主调度器：监听 mainQueue，处理 MAIN 会话任务
 */
export class MainScheduler {
  private readonly store: MainSchedulerOptions['store'];
  private readonly model: AgentRuntimeDependencies['model'];
  private readonly pollIntervalMs: number;

  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(options: MainSchedulerOptions) {
    this.store = options.store;
    this.model = options.model;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.step().catch((err) => {
        console.error('[MainScheduler] step error:', err);
      });
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    while (this.running) await new Promise(resolve => setTimeout(resolve, 10));
  }

  async step(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const claimed = await this.store.claimNextTask(
        ['MAIN'],
        30_000,
      );

      if (claimed) {
        const { run } = claimed;
        const agent = new MainAgent({
          store: this.store,
          model: this.model,
        });
        await agent.run(run.id);
      }
    } finally {
      this.running = false;
    }
  }
}
