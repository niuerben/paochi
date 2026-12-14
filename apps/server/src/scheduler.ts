import { chromium } from 'playwright-core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getJobIdentity, readJobDetail, releaseTaskPages } from '../../../packages/infrastructure/src/browser.js';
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
import { buildSearchProfile, scoreJobMatch } from '../../../packages/agent/src/recommendation.js';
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
    const resume = await this.store.getLatestResume?.();
    const profile = buildSearchProfile({ preference, resume });
    const defaultPreference: Preference = preference ?? {
      id: randomUUID(),
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      promptText: profile.keywords.join('、') || '未指定求职方向',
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

    if (profile.keywords.length) {
      rewrite.payload.keywords = profile.keywords;
      rewrite.payload.profile = profile;
      rewrite.reason += '目标岗位或经历关键词：' + profile.keywords.join('、');
    }
    const urls = /实习|intern/i.test(profile.preference || profile.roles[0] || '')
      ? [company.internshipUrl, company.campusUrl, company.atsUrl].filter((url): url is string =>
          !!url && !/\/position\/\d+\/detail/.test(url))
      : rewrite.payload.urls as string[];
    const task = await this.store.createTask({
      sessionId: SYSTEM_BACKGROUND_SESSION_ID,
      type: 'SEARCH_JOB',
      reason: rewrite.reason,
      payload: userId ? { ...rewrite.payload, urls: [...new Set(urls.length ? urls : rewrite.payload.urls as string[])], cruise: true, ownerKey: createHash('sha256').update(userId).digest('hex'), scannedCompanies: [company.name],
        outputDir: join(tmpdir(), 'paochi-exports', randomUUID()) } : rewrite.payload,
      dedupeKey: `${rewrite.dedupeKey}_${randomUUID().slice(0, 8)}`,
    });

    return task;
  }
}

function cruiseLimits() {
  const minutes = Number(process.env.CRUISE_TASK_MAX_MINUTES);
  const rounds = Number(process.env.CRUISE_STALL_RUNS);
  return {
    maxMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 45) * 60_000,
    stallRuns: Number.isSafeInteger(rounds) && rounds > 0 ? rounds : 8,
  };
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

  async step(): Promise<Task | undefined> {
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

        const cruise = !!task.payload.cruise;
        const search = task.type === 'SEARCH_JOB';
        if (cruise && search) {
          const scoped = this.store as SqliteStore;
          const current = buildSearchProfile({ preference: await scoped.getLatestPreference?.(),
            resume: await scoped.getLatestResume?.() });
          const previous = task.payload.profile as typeof current | undefined;
          if ((current.keywords.length || previous) && (!previous || previous.resumeVersion !== current.resumeVersion ||
            previous.preferenceVersion !== current.preferenceVersion)) {
            await this.store.commitTask(task.id, run.id, 'CANCELLED', {
              expectedGeneration: run.generation, error: 'SEARCH_PROFILE_CHANGED',
            });
            await releaseTaskPages(task.id);
            return this.store.getTask(task.id);
          }
        }
        const limits = cruiseLimits();
        // 沿已有 Run 链累计执行时间，排队间隔和其他公司的执行时间不计入。
        let spent = 0;
        let parent = cruise ? run.parentRunId : undefined;
        const visited = new Set<string>();
        while (parent && !visited.has(parent)) {
          visited.add(parent);
          const previous = await this.store.getRun(parent);
          if (!previous || previous.taskId !== task.id) break;
          spent += Math.max(0, Date.parse(previous.finishedAt ?? previous.updatedAt) - Date.parse(previous.createdAt));
          parent = previous.parentRunId;
        }
        const deadline = Date.parse(run.createdAt) + limits.maxMs - spent;
        if (cruise && Date.now() >= deadline) {
          await this.store.commitTask(task.id, run.id, 'FAILED', {
            expectedGeneration: run.generation, error: 'CRUISE_TIME_LIMIT',
          });
          if (search) await releaseTaskPages(task.id);
          return this.store.getTask(task.id);
        }
        const progress = task.payload.cruiseProgress as {
          uniqueJobs: number; stalledRuns: number; checkedIds: string[]; detailsPending: boolean;
        } | undefined;
        const company = typeof task.payload.company === 'string' ? task.payload.company : undefined;
        const store = new Proxy(this.store, {
          get: (target, key) => {
            if (key === 'commitTask') return async (taskId: string, runId: string, status: Task['status'],
              options: Parameters<RuntimeStorePort['commitTask']>[3]) => {
              const commit = target.commitTask as SqliteStore['commitTask'];
              if (!search && !cruise) return commit.call(target, taskId, runId, status, options);
              const checked = new Set(progress?.checkedIds ?? []);
              const missing: string[] = [];
              const details = { checked, pending: false, deadline: Math.min(deadline, Date.now() + 60_000) };
              const discoveredJobs = search && (status === 'SUCCEEDED' || cruise && ['QUEUED', 'FAILED'].includes(status))
                ? await this.exportedJobs(task, options?.checkpoint, missing, details) : [];
              let error = options?.error;
              if (cruise && search && (missing.length || status === 'SUCCEEDED' && !discoveredJobs.length &&
                !details.pending && !task.payload.profile)) {
                status = 'FAILED';
                error = missing.length ? '详情未能核实：' + missing.join('、').slice(0, 350) : '缺少真实岗位回执';
              }
              const detailsPending = cruise && search && status === 'SUCCEEDED' && details.pending;
              if (detailsPending) {
                status = 'QUEUED';
                error = 'DETAILS_PENDING';
              }
              const identities = new Set<string>();
              if (cruise && search && company) {
                for (const batch of await target.getJobBatches(taskId, company)) {
                  for (const job of batch.jobs) identities.add(getJobIdentity(job, batch.sourceUrl));
                }
              }
              const uniqueJobs = Math.max(progress?.uniqueJobs ?? 0, identities.size);
              const advanced = uniqueJobs > (progress?.uniqueJobs ?? 0) || checked.size > (progress?.checkedIds.length ?? 0);
              const stalledRuns = advanced ? 0 : (progress?.stalledRuns ?? 0) + 1;
              // 有明确目标且多轮未发现任何岗位时，让出巡航机会给下一家公司。
              const stallLimit = search && task.payload.profile && !uniqueJobs && !checked.size
                ? Math.min(3, limits.stallRuns) : limits.stallRuns;
              if (cruise && status === 'QUEUED' && (Date.now() >= deadline || stalledRuns >= stallLimit)) {
                status = 'FAILED';
                error = Date.now() >= deadline ? 'CRUISE_TIME_LIMIT' : 'CRUISE_NO_PROGRESS';
              }
              // 续跑可能再次返回历史批次，推荐只领取这次新增的有效岗位。
              const previousIds = new Set(progress?.checkedIds ?? []);
              const freshIds = discoveredJobs.filter(job => !previousIds.has(job.id)).map(job => job.id);
              const enqueueRecommendation = search && (cruise ? freshIds.length > 0 : status === 'SUCCEEDED');
              return commit.call(target, taskId, runId, status, {
                ...options, error,
                ...(cruise ? { cruiseProgress: { uniqueJobs, stalledRuns, checkedIds: [...checked], detailsPending },
                  runUpdates: { ...options?.runUpdates, finishedAt: new Date().toISOString(), error } } : {}),
                ...(enqueueRecommendation || discoveredJobs.length ? { discoveredJobs } : {}),
                ...(enqueueRecommendation ? { followupTask: {
                  sessionId: task.sessionId, type: 'RECOMMEND_JOB',
                  reason: `为 ${company ?? '目标企业'} 新发现岗位执行智能推荐打分；原始目标：${task.reason}`,
                  payload: { ...task.payload, cruiseProgress: undefined, sourceTaskId: task.id,
                    ...(cruise ? { jobIds: freshIds } : {}) },
                  dedupeKey: cruise ? 'recommend_' + task.id + '_' + createHash('sha256').update(freshIds.sort().join()).digest('hex')
                    : `recommend_cascade_${task.id}`,
                } } : {}),
              });
            };
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const runtimePolicy = cruise ? { maxRunDurationMs: Math.max(1, Math.min(90_000, deadline - Date.now())) } : undefined;
        if (search && cruise && progress?.detailsPending) {
          // Agent 已完整导出，只续核剩余详情，不再让模型重复搜索。
          const checkpoint = await this.store.getLatestCheckpoint(task.id);
          if (!checkpoint || checkpoint.phase !== 'DONE') {
            await this.store.commitTask(task.id, run.id, 'FAILED', {
              expectedGeneration: run.generation, error: 'CHECKPOINT_CONFLICT',
            });
          } else {
            await store.commitTask(task.id, run.id, 'SUCCEEDED', {
              expectedGeneration: run.generation, checkpoint: { ...checkpoint, runId: run.id },
            });
          }
          if ((await store.getTask(task.id))?.status !== 'QUEUED') await releaseTaskPages(task.id);
        } else {
          const agent = search ? this.createSearchAgent({
            store, model: this.model, runtimePolicy,
            jobStore: this.store, companyStore: this.store, jobBatchStore: this.store,
          }) : this.createRecommendAgent({ store, model: this.model, runtimePolicy });
          const heartbeat = cruise ? setInterval(() => {
            void this.store.renewLease(task.id, run.id, 30_000).catch(() => {});
          }, 10_000) : undefined;
          try {
            await agent.run(run.id);
          } catch (error) {
            const current = await this.store.getTask(task.id);
            if (!cruise || current?.status !== 'RUNNING' || current.lastRunId !== run.id) throw error;
            // 无法恢复的执行异常也必须释放队列；已转交给其他 Run 的任务不能覆盖。
            await this.store.commitTask(task.id, run.id, 'FAILED', {
              expectedGeneration: run.generation, error: error instanceof Error ? error.message : 'CRUISE_EXECUTION_FAILED',
            });
            if (search) await releaseTaskPages(task.id);
          } finally {
            clearInterval(heartbeat);
          }
        }
        return this.store.getTask(task.id);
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

  private async exportedJobs(task: Task, checkpoint: Checkpoint | undefined, missing: string[],
    details: { checked: Set<string>; pending: boolean; deadline: number }): Promise<Job[]> {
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
    const scoped = this.store as SqliteStore;
    const preference = task.payload.cruise ? await scoped.getLatestPreference?.() : undefined;
    const resume = task.payload.cruise ? await scoped.getLatestResume?.() : undefined;
    const profile = buildSearchProfile({ preference, resume });
    const personalized = !!profile.keywords.length;
    const collected = [...jobs.values()].filter(job => {
      if (!personalized || !profile.roles.length) return true;
      // 仅过滤已有明确目标且标题、摘要均没有相关证据的岗位。
      return scoreJobMatch(job, { profile }) >= 12;
    });
    const hydrated = new Set<string>();
    if (task.payload.cruise && collected.length) {
      const pending: Job[] = [];
      for (const job of collected) {
        const previous = await this.store.getJobById(job.id);
        if (previous?.detailUrl && previous.detailUrl === job.detailUrl && previous.updatedAt >= task.createdAt) {
          Object.assign(job, previous);
          hydrated.add(job.id);
          details.checked.add(job.id);
        } else if (!details.checked.has(job.id)) {
          pending.push(job);
        }
      }
      if (pending.length) {
        const heartbeat = setInterval(() => {
          void this.store.renewLease(task.id, task.lastRunId!, 30000).catch(() => {});
        }, 8000);
        let browser;
        try {
          if (pending.some(job => job.detailUrl)) browser = await chromium.launch({ channel: 'chrome', headless: true });
          const context = await browser?.newContext();
          for (let i = 0; i < pending.length; i += 3) {
            if (Date.now() >= details.deadline) {
              details.pending = true;
              break;
            }
            await Promise.all(pending.slice(i, i + 3).map(async job => {
              if (!job.detailUrl || !context) {
                if (!/职责|职位描述/.test(job.text) || !/要求|资格/.test(job.text)) missing.push(job.title);
                else { details.checked.add(job.id); hydrated.add(job.id); }
                return;
              }
              const detail = await readJobDetail(context, job.detailUrl, job.title)
                .catch(() => readJobDetail(context, job.detailUrl!, job.title)).catch(() => undefined);
              if (!detail) {
                missing.push(job.title);
                return;
              }
              job.text = detail.text;
              hydrated.add(job.id);
              if (detail.closed) job.status = 'CLOSED';
              details.checked.add(job.id);
            }));
          }
        } finally {
          clearInterval(heartbeat);
          await browser?.close();
        }
      }
    }
    const verified = collected.filter(job => !task.payload.cruise || hydrated.has(job.id));
    if (!task.payload.cruise || !verified.length) return verified;
    if (!personalized) return verified;
    return verified.filter(job => job.status === 'OPEN' && scoreJobMatch(job, { profile }) >= 60);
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
