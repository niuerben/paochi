import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { CodexThreadBusy, runCodexTurn, syncCodexThreadToPaochi } from '../../../../packages/agent/src/codex.js';
import { CodexAppServerBridge } from '../../../../packages/infrastructure/src/codex-app-server.js';
import {
  SYSTEM_BACKGROUND_SESSION_ID,
  authCredentialsInput,
  cruiseSettingsUpdateInput,
  cruiseTriggerInput,
  dislikeInput,
  importJobInput,
  messageInput,
  modelConfigurationInput,
  resumeCompareInput,
  resumeReorderInput,
  updatePreferenceInput,
  updateResumeInput,
  type CompanyDirectory,
  type Job,
  type ModelConfiguration,
  type ModelPort as ModelPortContract,
  type Session,
  fetchInterviewInput, updateInterviewMasteryInput, importInterviewInput,
} from '@paochi/contracts';
import { companyWeight, isBlocked, jobWeights, parsePreferenceWeightSignals } from '../../../../packages/agent/src/preference-weights.js';
import { planCruise, classifyRole } from '../../../../packages/agent/src/cruise.js';
import { buildSearchProfile, scoreJobMatch, evaluateMatch } from '../../../../packages/agent/src/recommendation.js';
import { MainAgent } from '../../../../packages/agent/src/runtime.js';
import { SqliteStore } from '../../../../packages/infrastructure/src/store.js';
import { ModelPort } from '../../../../packages/infrastructure/src/model.js';
import { analyzeResumeContent, compareTwoResumes, extractPdfText } from '../../../../packages/infrastructure/src/resume-analyzer.js';
import { BackgroundScheduler, DefaultTaskGenerator } from '../scheduler.js';
import { createServerLogger, type ServerLogger } from '../logger.js';
import { fetchAndBuildInterviewCampaign, buildInterviewCampaignFromPosts } from '../../../../packages/agent/src/interview.js';
import type { AgentRequest } from '../agent-process.js';

export interface ServerAppOptions {
  store: SqliteStore;
  agents?: {
    dispatchAgentRequest(request: Omit<AgentRequest, 'id'>): Promise<Response>;
    stopUserAgents(userId: string): Promise<void>;
  };
  /** Only supplied by the private worker channel, never by HTTP headers. */
  agentUser?: { id: string; username: string };
  startedAt?: number;
  model?: (ModelPortContract & { configured?: boolean }) | null;
  modelConfig?: ModelConfiguration;
  env?: Record<string, string | undefined>;
  logger?: ServerLogger;
  resumeDir?: string;
  cruiseCooldownMs?: number;
  nowProvider?: () => number;
  enableLiveSearch?: boolean;
  cruiseCrawler?: (ctx: {
    company: CompanyDirectory;
    userId: string;
    store: SqliteStore;
  }) => Promise<Array<Omit<Job, 'id' | 'version' | 'createdAt' | 'updatedAt' | 'contentHash'> & { contentHash?: string }>>;
}

const DEFAULT_PREF_ID = '00000000-0000-4000-8000-000000000002';
const DEFAULT_RESUME_ID = '00000000-0000-4000-8000-000000000003';
const DEFAULT_POLICY_ID = '00000000-0000-4000-8000-000000000004';
const GUEST_USER_ID = 'guest';

const ok = <T>(data: T) => ({ ok: true as const, data, requestId: randomUUID() });
const fail = (code: string, message: string, retryable = false) => ({
  ok: false as const,
  error: { code, message, retryable },
  requestId: randomUUID(),
});

export function createServerApp(options: ServerAppOptions) {
  const { store } = options;
  const logger = options.logger ?? createServerLogger({ silent: true });
  const injectedModel: (ModelPortContract & { configured?: boolean }) | null = options.model ?? null;
  let envModel: (ModelPortContract & { configured?: boolean }) | null = null;
  const activeCruiseUsers = new Set<string>();


  const buildModelFromConfig = (cfg: ModelConfiguration) =>
    Object.assign(
      new ModelPort({
        protocol: cfg.protocol ?? 'Chat-Completetions',
        base_url: cfg.baseUrl,
        api_key: cfg.key,
        model: cfg.model,
      }),
      { configured: true },
    ) as unknown as ModelPortContract & { configured?: boolean };

  if (options.model === undefined && options.env) {
    const envKey = options.env.MODEL_API_KEY?.trim() || options.env.TEST_MODEL_API_KEY?.trim();
    const envModelName = options.env.MODEL_NAME?.trim() || options.env.TEST_MODEL_NAME?.trim();
    const envBaseUrl = options.env.MODEL_BASE_URL?.trim() || options.env.TEST_MODEL_BASE_URL?.trim();
    const rawProto = options.env.MODEL_PROTOCOL?.trim() || options.env.TEST_MODEL_PROTOCOL?.trim();
    const envProtocol =
      rawProto === 'Response' || rawProto === 'Chat-Completetions' || rawProto === 'Anthropic Messeages'
        ? rawProto
        : 'Chat-Completetions';
    if (envKey && envModelName && envBaseUrl) {
      const parsedEnv = modelConfigurationInput.safeParse({
        key: envKey,
        model: envModelName,
        baseUrl: envBaseUrl,
        protocol: envProtocol,
      });
      if (parsedEnv.success) {
        envModel = buildModelFromConfig(parsedEnv.data);
      }
    }
  }

  const SESSION_COOKIE_NAME = 'paochi_session';
  const readSessionCookie = (cookieHeader?: string): string | undefined => {
    if (!cookieHeader) return undefined;
    for (const part of cookieHeader.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === SESSION_COOKIE_NAME) return decodeURIComponent(v.join('='));
    }
    return undefined;
  };
  const buildSessionCookie = (token: string, maxAgeSec = 7 * 24 * 60 * 60) =>
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;

  const resolveUser = (cookieHeader?: string): { id: string; username: string } => {
    if (options.agentUser) return options.agentUser;
    const token = readSessionCookie(cookieHeader);
    if (!token) return { id: GUEST_USER_ID, username: 'guest' };
    const user = store.getUserBySessionToken(token);
    return user ? { id: user.id, username: user.username } : { id: GUEST_USER_ID, username: 'guest' };
  };

  const resolveUserId = (cookieHeader?: string): string => resolveUser(cookieHeader).id;

  const resolveModelForUser = (
    userId: string,
    username?: string,
  ): (ModelPortContract & { configured?: boolean }) | null => {
    const persisted = store.getModelConfig(userId);
    if (persisted) {
      return buildModelFromConfig({
        key: persisted.key,
        model: persisted.model,
        baseUrl: persisted.baseUrl,
        protocol: persisted.protocol,
      });
    }
    if (injectedModel && injectedModel.configured !== false) return injectedModel;
    if (options.model === null) return null;
    if (username === 'admin' || username === 'test') {
      return envModel;
    }
    return null;
  };

  const ensureDefaultSession = async (userId: string, sessionId?: string): Promise<Session> => {
    const existingList = await store.listSessions(userId);
    if (sessionId) {
      const match = await store.getSession(sessionId, userId);
      if (match) return match;
    } else if (existingList[0]) {
      return existingList[0];
    }
    const now = new Date().toISOString();
    const id = sessionId ?? randomUUID();
    const session: Session = {
      id,
      version: 1,
      createdAt: now,
      updatedAt: now,
      subject: { kind: 'conversation', id, version: 1 },
      title: '求职主对话',
      summary: '',
      summaryThrough: 0,
    };
    await store.saveSession(session, userId);
    return session;
  };

  const app = new Hono();

  app.use('/api/v1/*', async (c, next) => {
    const start = Date.now();
    if (options.agents && c.req.method === 'POST' && [
      '/api/v1/sessions/messages', '/api/v1/cruise/trigger', '/api/v1/resumes/upload', '/api/v1/resumes/compare',
    ].includes(c.req.path)) {
      const user = resolveUser(c.req.header('cookie'));
      if (user.id === GUEST_USER_ID) return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
      const body = Buffer.from(await c.req.arrayBuffer());
      if (resolveUserId(c.req.header('cookie')) !== user.id) return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
      if (c.req.path === '/api/v1/sessions/messages' && (await c.req.json().catch(() => null))?.runtimeType === 'codex') {
        return next();
      }
      return options.agents.dispatchAgentRequest({
        user, path: c.req.path, body, contentType: c.req.header('content-type') ?? 'application/json',
      });
    }
    await next();
    const path = c.req.path;
    if (path === '/api/v1/sync' && c.res.status === 200) {
      return;
    }
    const u = resolveUser(c.req.header('cookie'));
    logger.http(c.req.method, path, c.res.status, Date.now() - start, u.username);
  });

  app.get('/api/v1/auth/me', (c) => {
    const token = readSessionCookie(c.req.header('cookie'));
    const user = token ? store.getUserBySessionToken(token) ?? null : null;
    return c.json(ok({ user }));
  });

  app.post('/api/v1/auth/register', async (c) => {
    const body: unknown = await c.req.json();
    const parsed = authCredentialsInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '用户名至少2位、密码至少6位'), 400);
    }
    try {
      const user = store.createUser(parsed.data.username, parsed.data.password);
      const session = store.createUserSession(user.id);
      c.header('Set-Cookie', buildSessionCookie(session.token));
      return c.json(ok({ user }));
    } catch (err) {
      if (err instanceof Error && err.message === 'USER_EXISTS') {
        return c.json(fail('USER_EXISTS', '该用户名已存在'), 409);
      }
      throw err;
    }
  });

  app.post('/api/v1/auth/login', async (c) => {
    const body: unknown = await c.req.json();
    const parsed = authCredentialsInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '请输入有效账号与密码'), 400);
    }
    const user = store.verifyUser(parsed.data.username, parsed.data.password);
    if (!user) {
      return c.json(fail('INVALID_CREDENTIALS', '用户名或密码错误'), 401);
    }
    const session = store.createUserSession(user.id);
    c.header('Set-Cookie', buildSessionCookie(session.token));
    return c.json(ok({ user }));
  });

  app.post('/api/v1/auth/logout', async (c) => {
    const token = readSessionCookie(c.req.header('cookie'));
    if (token) {
      const user = store.getUserBySessionToken(token);
      if (user) {
        store.revokeUserSessions(user.id);
        if (options.agents) await options.agents.stopUserAgents(user.id);
        else store.cancelUserTasks(user.id);
      }
    }
    c.header('Set-Cookie', buildSessionCookie('', 0));
    return c.json(ok({ loggedOut: true as const }));
  });

  app.get('/api/v1/system/health', (c) => {
    const user = resolveUser(c.req.header('cookie'));
    const configured = Boolean(resolveModelForUser(user.id, user.username));
    return c.json(
      ok({
        ready: true,
        modelConfigured: configured,
        processId: process.pid,
        modelReady: configured,
      }),
    );
  });

  const nextPull = new Map<string, number>();
  const refreshCodex = (userId: string) => {
    if (userId === GUEST_USER_ID || Date.now() < (nextPull.get(userId) ?? 0)) return;
    nextPull.set(userId, Date.now() + 15000);
    for (const sessionId of store.codexSessionIds(userId)) {
      void syncCodexThreadToPaochi(store, userId, sessionId).catch(() => {});
    }
  };

  const getState = async (c: Context) => {
    const user = resolveUser(c.req.header('cookie'));
    const userId = user.id;
    refreshCodex(userId);
    const now = new Date().toISOString();
    const [pref, res, rawJobs, sessions, messages, tasks] = await Promise.all([
      store.getLatestPreference(userId),
      store.getLatestResume(userId),
      userId === GUEST_USER_ID ? Promise.resolve([]) : store.recallJobs({ status: 'ALL', limit: 100, offset: 0 }, userId),
      store.listSessions(userId),
      store.listAllMessages(200, userId),
      store.listTasksByUser(userId, 100),
    ]);
    const profile = buildSearchProfile({ preference: pref, resume: res, weights: await store.listPreferenceWeights(userId) });
    const jobs = rawJobs.map(job => {
      const match = evaluateMatch(job, profile);
      return { ...job, matchScore: match.score, matchEvidence: match.evidence };
    });

    const fallbackPref = {
      id: DEFAULT_PREF_ID,
      version: 1,
      createdAt: now,
      updatedAt: now,
      promptText: '',
    };
    const fallbackResume = {
      id: DEFAULT_RESUME_ID,
      version: 1,
      createdAt: now,
      updatedAt: now,
      content: '',
      isActive: true,
    };
    const defaultPolicy = {
      id: DEFAULT_POLICY_ID,
      version: 1,
      createdAt: now,
      updatedAt: now,
      timezone: 'Asia/Shanghai',
      quietStart: 23,
      quietEnd: 7,
      opportunityLimit: 5,
      clarificationLimit: 3,
      paused: false,
    };

    const configured = Boolean(resolveModelForUser(user.id, user.username));
    return c.json(
      ok({
        preference: pref ?? fallbackPref,
        resume: res ?? fallbackResume,
        jobs,
        opportunities: [],
        preparations: [],
        artifacts: [],
        applications: [],
        offers: [],
        cards: [],
        responses: [],
        sessions,
        messages,
        tasks,
        runs: [],
        notifications: [],
        policy: defaultPolicy,
        triggers: [],
        sources: [],
        usage: [],
        modelConfigured: configured,
        modelReady: configured,
      }),
    );
  };
  app.get('/api/v1/system/state', getState);
  app.get('/api/v1/state', getState);

  app.get('/api/v1/sync', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    refreshCodex(userId);
    const rawAfter = c.req.query('after') ?? '0';
    const after = Number(rawAfter);
    if (!Number.isSafeInteger(after) || after < 0) {
      return c.json(fail('INVALID_CURSOR', 'after 游标必须为非负整数'), 400);
    }
    const events = await store.listEvents(after, userId);
    return c.json(ok(events));
  });

  app.get('/api/v1/preference', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const pref = await store.getLatestPreference(userId);
    const now = new Date().toISOString();
    return c.json(
      ok(
        pref ?? {
          id: DEFAULT_PREF_ID,
          version: 1,
          createdAt: now,
          updatedAt: now,
          promptText: '',
        },
      ),
    );
  });

  app.post('/api/v1/preference/update', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const body: unknown = await c.req.json();
    const parsed = updatePreferenceInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '无效偏好输入'), 400);
    }
    const current = await store.getLatestPreference(userId);
    const now = new Date().toISOString();
    const next = {
      id: current?.id ?? randomUUID(),
      version: (current?.version ?? 0) + 1,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
      promptText: parsed.data.promptText,
    };
    await store.savePreference(next, userId);
    await store.appendEvent({
      type: 'preference.updated',
      entityKind: 'preference',
      entityId: next.id,
      version: next.version,
      data: next,
      createdAt: now,
      userId,
    });
    return c.json(ok(next));
  });

  app.get('/api/v1/resume', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const res = await store.getLatestResume(userId);
    const now = new Date().toISOString();
    return c.json(
      ok(
        res ?? {
          id: DEFAULT_RESUME_ID,
          version: 1,
          createdAt: now,
          updatedAt: now,
          content: '',
          isActive: true,
        },
      ),
    );
  });

  app.post('/api/v1/resume/update', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const body: unknown = await c.req.json();
    const parsed = updateResumeInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '无效简历输入'), 400);
    }
    const current = await store.getLatestResume(userId);
    const now = new Date().toISOString();
    const next = {
      id: current?.id ?? randomUUID(),
      version: (current?.version ?? 0) + 1,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
      content: parsed.data.content,
      isActive: true,
    };
    await store.saveResume(next, userId);
    await store.appendEvent({
      type: 'resume.updated',
      entityKind: 'resume',
      entityId: next.id,
      version: next.version,
      data: next,
      createdAt: now,
      userId,
    });
    return c.json(ok(next));
  });

  app.post('/api/v1/system/model', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const body: unknown = await c.req.json();
    const parsed = modelConfigurationInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '无效模型配置'), 400);
    }
    const protocol = parsed.data.protocol ?? 'Chat-Completetions';
    store.saveModelConfig(
      {
        protocol,
        baseUrl: parsed.data.baseUrl,
        model: parsed.data.model,
        key: parsed.data.key,
      },
      userId,
    );
    return c.json(
      ok({
        modelConfigured: true,
        model: parsed.data.model,
        baseUrl: parsed.data.baseUrl,
        modelReady: true,
      }),
    );
  });

  app.get('/api/v1/sessions', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const sessions = await store.listSessions(userId);
    return c.json(ok(sessions));
  });

  app.get('/api/v1/sessions/:id/messages', async (c) => {
    const userId = resolveUserId(c.req.header('cookie'));
    const messages = await store.getMessages(c.req.param('id'), 200, userId);
    return c.json(ok(messages));
  });

  let catalog: ReturnType<CodexAppServerBridge['catalog']> | undefined;
  app.get('/api/runtimes/codex/models', async c => {
    if (!catalog || c.req.query('refresh') === '1') catalog = new CodexAppServerBridge().catalog();
    return c.json(await catalog);
  });

  const subscribers = new Map<string, Set<(event: string, data: string) => void>>();
  const publishCodexEvent = (userId: string, event: string, params: unknown) => {
    for (const send of subscribers.get(userId) ?? []) send(event, JSON.stringify(params));
  };
  app.get('/api/runtimes/codex/events', c => {
    const userId = resolveUserId(c.req.header('cookie'));
    if (userId === GUEST_USER_ID) return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    return streamSSE(c, async stream => {
      const listeners = subscribers.get(userId) ?? new Set();
      subscribers.set(userId, listeners);
      const send = (event: string, data: string) => { void stream.writeSSE({ event, data }); };
      listeners.add(send);
      try {
        await new Promise<void>(resolve => {
          stream.onAbort(resolve);
          send('ready', '{}');
        });
      } finally {
        listeners.delete(send);
        if (!listeners.size) subscribers.delete(userId);
      }
    });
  });

  const busy = new Set<string>();
  const handleMessages = async (c: Context) => {
    const user = resolveUser(c.req.header('cookie'));
    const userId = user.id;
    const body = await c.req.json().catch(() => null);
    const parsed = messageInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '消息内容不能为空'), 400);
    }

    const signals = parsePreferenceWeightSignals(parsed.data.text);
    const applySignals = async () => {
      if (signals.length && userId !== GUEST_USER_ID) await store.adjustPreferenceWeights(userId, signals);
    };
    if (parsed.data.runtimeType === 'codex') {
      if (userId === GUEST_USER_ID) return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
      if (body.sessionId !== undefined && (typeof body.sessionId !== 'string' || !await store.getSession(body.sessionId, userId))) {
        return c.json(fail('INVALID_INPUT', '无效会话'), 400);
      }
      const key = JSON.stringify([userId, body.sessionId ?? null]);
      if (busy.has(key)) return c.json(fail('CODEX_THREAD_BUSY', '该对话正在处理中，请稍后重试', true), 409);
      busy.add(key);
      try {
        const session = await ensureDefaultSession(userId, body.sessionId);
        await applySignals();
        const task = await runCodexTurn(store, user, session.id, parsed.data,
          (event, params) => publishCodexEvent(userId, event, params));
        return c.json(ok(task));
      } catch (error) {
        if (error instanceof CodexThreadBusy) return c.json(fail('CODEX_THREAD_BUSY', error.message, true), 409);
        return c.json(fail('CODEX_ERROR', error instanceof Error ? error.message : 'Codex 运行失败'), 502);
      } finally {
        busy.delete(key);
      }
    }
    const session = await ensureDefaultSession(userId, body.sessionId);
    const now = new Date().toISOString();

    const userMessage = {
      id: randomUUID(),
      version: 1,
      createdAt: now,
      updatedAt: now,
      sessionId: session.id,
      role: 'user' as const,
      text: parsed.data.text,
    };
    await store.appendMessage(userMessage, userId);
    await applySignals();
    await store.appendEvent({
      type: 'message.created',
      entityKind: 'message',
      entityId: userMessage.id,
      version: 1,
      data: userMessage,
      createdAt: now,
      userId,
    });

    const [prefBefore, resume, settings, history] = await Promise.all([
      store.getLatestPreference(userId), store.getLatestResume(userId),
      store.getCruiseSettings(userId), store.listTasksByUser(userId, 100),
    ]);
    const profile = buildSearchProfile({ preference: prefBefore, resume });
    const role = classifyRole(profile.roles[0] ?? '') || profile.roles[0] || '未指定';
    const owner = createHash('sha256').update(userId).digest('hex');
    const clock = new Date(options.nowProvider?.() ?? Date.now());
    const hour = clock.getHours();
    const quiet = settings.quietModeEnabled && (settings.quietStart > settings.quietEnd
      ? hour >= settings.quietStart || hour < settings.quietEnd
      : hour >= settings.quietStart && hour < settings.quietEnd);
    const today = clock.setHours(0, 0, 0, 0);
    const plan = store.getCruiseState(owner, role).find(s => s.company === '@plan' && s.checkedAt >= today);
    const budget = Math.min(10, Math.max(1, Math.floor(Number(options.env?.CRUISE_MAX_COMPANIES ??
      process.env.CRUISE_MAX_COMPANIES ?? 10) || 10)));
    const used = plan?.used ?? 0;
    const active = history.filter(t => ['SEARCH_JOB', 'RECOMMEND_JOB'].includes(t.type) &&
      (t.status === 'RUNNING' || t.status === 'QUEUED'));
    const cruiseSummary = [
      `自动巡航${settings.enabled ? '开' : '关'}，定时搜索${settings.scheduledSearch ? '开' : '关'}，当前${quiet ? '静默' : '非静默'}`,
      `${role}方向今日上限${budget}家，今日已用${used}家，预算还剩${Math.max(0, budget - used)}家`,
      plan ? `计划剩余${plan.plan?.length ?? 0}家` : '今日尚无计划',
      '计划和预算按企业计数。上限不是计划数。计划剩余0家只说明当前没有待查企业，不能据此推断岗位数量、搜索成败或预算用完。重新登录沿用当天计划。还有预算时系统发现新的对口招聘证据可自动补查，无需用户点名，否则次日再规划。',
      '最近任务中正在执行或排队的搜索和推荐：' + (active.slice(0, 5).map(t =>
        [t.payload.cruise ? '自动巡航' : '普通任务', t.type, t.status, t.payload.company].filter(Boolean).join(' ')).join('、') || '无'),
    ].join('。');
    const task = await store.createTask(
      {
        sessionId: session.id,
        type: 'MAIN',
        reason: 'USER_MESSAGE',
        payload: { text: parsed.data.text, cruiseSummary, weightsApplied: signals.length > 0 },
        dedupeKey: `main-msg:${userMessage.id}`,
      },
      userId,
    );

    let assistantReply = '';
    const currentUser = resolveUser(c.req.header('cookie'));
    const userModel = resolveModelForUser(userId, currentUser.username);

    if (userModel) {
      const userScopedStore = store.forUser(userId);
      const agent = new MainAgent({ store: userScopedStore, model: userModel });
      const modelStart = Date.now();
      logger.log('MODEL', `MainAgent 开始推理`, `user=${currentUser.username} text="${parsed.data.text.slice(0, 30)}"`);
      try {
        const runResult = await agent.run(task.id);
        logger.log('MODEL', `MainAgent 完成 (${Date.now() - modelStart}ms)`, `status=${runResult.status}`);
        const lastAssistant = runResult.checkpoint?.messages.at(-1);
        if (runResult.status === 'SUCCEEDED' && lastAssistant?.role === 'assistant' &&
            !lastAssistant.tool_calls?.length && lastAssistant.content?.trim()) {
          assistantReply = lastAssistant.content;
        } else {
          assistantReply = runResult.task.error
            ? `这次没能生成完整回答，原因是 ${runResult.task.error}。`
            : '这次没有生成完整回答，请稍后重试。';
        }
      } catch (err) {
        assistantReply = `模型调用失败：${err instanceof Error ? err.message : String(err)}`;
      }
    } else {
      assistantReply = '尚未配置 AI 模型，请点击左下角账号卡「··· → AI 配置」填写模型名称、Base URL 与 API Key。';
    }

    const prefAfter = await store.getLatestPreference(userId);
    if (prefAfter && prefAfter.version !== prefBefore?.version) {
      assistantReply = assistantReply.replace(/^已(?:为你|为您)?更新(?:了)?(?:求职)?偏好(?=[：:，。])/, '已更新求职偏好');
    }
    const replyNow = new Date().toISOString();
    const assistantMessage = {
      id: randomUUID(),
      version: 1,
      createdAt: replyNow,
      updatedAt: replyNow,
      sessionId: session.id,
      role: 'assistant' as const,
      text: assistantReply,
      taskId: task.id,
    };
    await store.appendMessage(assistantMessage, userId);
    await store.appendEvent({
      type: 'message.created',
      entityKind: 'message',
      entityId: assistantMessage.id,
      version: 1,
      data: assistantMessage,
      createdAt: replyNow,
      userId,
    });

    if (prefAfter && prefAfter.version !== prefBefore?.version) {
      await store.appendEvent({
        type: 'preference.updated',
        entityKind: 'preference',
        entityId: prefAfter.id,
        version: prefAfter.version,
        data: prefAfter,
        createdAt: replyNow,
        userId,
      });
    }

    const finalTask = (await store.getTask(task.id)) ?? task;
    return c.json(ok(finalTask));
  };
  app.post('/api/v1/sessions/messages', handleMessages);
  app.post('/api/messages', handleMessages);

  app.post('/api/v1/jobs/import', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录后再导入岗位'), 401);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = importJobInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '岗位信息不完整'), 400);
    }
    const now = new Date().toISOString();
    const jobId = randomUUID();
    const contentHash = `manual:${user.id}:${parsed.data.company}:${parsed.data.title}:${jobId}`;
    const job = {
      id: jobId,
      version: 1,
      createdAt: now,
      updatedAt: now,
      company: parsed.data.company || '未知企业',
      title: parsed.data.title,
      text: parsed.data.text,
      locations: parsed.data.location ? [parsed.data.location] : [],
      salary: parsed.data.salary ? { status: 'known' as const, value: parsed.data.salary } : { status: 'unknown' as const },
      url: parsed.data.url, categories: [], sourceId: 'manual', sourceKey: jobId,
      status: parsed.data.status ?? ('OPEN' as const),
      contentHash,
    };
    await store.upsertJob(job, user.id);
    return c.json(ok(job));
  });

  app.get('/api/v1/interviews', c => { const user=resolveUser(c.req.header('cookie')); if(user.id===GUEST_USER_ID)return c.json(fail('UNAUTHENTICATED','请先登录'),401); return c.json(ok(store.listInterviewBank(user.id))); });
  app.post('/api/v1/interviews/fetch', async c => { const user=resolveUser(c.req.header('cookie')); if(user.id===GUEST_USER_ID)return c.json(fail('UNAUTHENTICATED','请先登录'),401); const parsed=fetchInterviewInput.safeParse(await c.req.json().catch(()=>null)); if(!parsed.success)return c.json(fail('INVALID_INPUT',parsed.error.issues[0]?.message??'参数无效'),400); try{return c.json(ok(await fetchAndBuildInterviewCampaign(store,user.id,parsed.data)));}catch(e){return c.json(fail('INTERVIEW_FETCH_FAILED',e instanceof Error?e.message:String(e),true),502);} });
  app.patch('/api/v1/interviews/questions/:id/mastery', async c => { const user=resolveUser(c.req.header('cookie')); if(user.id===GUEST_USER_ID)return c.json(fail('UNAUTHENTICATED','请先登录'),401); const p=updateInterviewMasteryInput.safeParse(await c.req.json().catch(()=>null)); if(!p.success)return c.json(fail('INVALID_INPUT','掌握度无效'),400); const q=store.updateInterviewQuestionMastery(user.id,c.req.param('id'),p.data.mastery); return q?c.json(ok(q)):c.json(fail('NOT_FOUND','题目不存在'),404); });
  app.post('/api/v1/interviews/import', async c => { const user=resolveUser(c.req.header('cookie')); if(user.id===GUEST_USER_ID)return c.json(fail('UNAUTHENTICATED','请先登录'),401); const p=importInterviewInput.safeParse(await c.req.json().catch(()=>null)); if(!p.success)return c.json(fail('INVALID_INPUT','面经内容无效'),400); const post={id:randomUUID(),source:'manual',sourceUrl:p.data.url??`manual://${randomUUID()}`,title:p.data.title??'手动导入',content:p.data.rawText,contentHash:createHash('sha256').update(p.data.rawText).digest('hex'),fetchedAt:new Date().toISOString()}; const campaign=buildInterviewCampaignFromPosts([post],p.data.company,p.data.jobTitle); return c.json(ok(store.upsertInterviewCampaign(user.id,campaign,[post]))); });

  app.get('/api/v1/jobs', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(ok({ items: [], total: 0, openCount: 0, closedCount: 0 }));
    }
    const statusParam = c.req.query('status') ?? 'ALL';
    const status = statusParam === 'OPEN' || statusParam === 'CLOSED' ? statusParam : 'ALL';
    const keyword = c.req.query('keyword') ?? '';
    const limit = Number(c.req.query('limit') ?? 20);
    const offset = Number(c.req.query('offset') ?? 0);
    const [preference, resume] = await Promise.all([
      store.getLatestPreference(user.id), store.getLatestResume(user.id),
    ]);
    const profile = buildSearchProfile({ preference, resume, weights: await store.listPreferenceWeights(user.id) });
    const page = await store.recallJobsPage(
      {
        status,
        keyword,
        limit: Number.isFinite(limit) ? limit : 20,
        offset: Number.isFinite(offset) ? offset : 0,
      },
      user.id,
      job => scoreJobMatch(job, { profile }),
    );
    for (const job of page.items) job.matchEvidence = evaluateMatch(job, profile).evidence;
    return c.json(ok(page));
  });

  app.get('/api/v1/jobs/:id', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    const job = await store.getJobById(c.req.param('id'), user.id);
    if (!job) {
      return c.json(fail('NOT_FOUND', '未找到对应岗位'), 404);
    }
    const match = evaluateMatch(job, buildSearchProfile({ weights: await store.listPreferenceWeights(user.id), preference: await store.getLatestPreference(user.id),
      resume: await store.getLatestResume(user.id) }));
    return c.json(ok({ ...job, matchScore: match.score, matchEvidence: match.evidence }));
  });

  app.get('/api/v1/cruise/settings', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    const settings = await store.getCruiseSettings(user.id);
    return c.json(ok(settings));
  });

  app.post('/api/v1/cruise/settings', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录后修改巡航设置'), 401);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = cruiseSettingsUpdateInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', '巡航设置格式无效'), 400);
    }
    const updated = await store.saveCruiseSettings(parsed.data, user.id);
    return c.json(ok(updated));
  });

  const runUserCruise = async (userId: string, model: ModelPortContract | null, maxCompanies: number, nowMs: number) => {
    const scoped = store.forUser(userId);
    const primary = scoped.listResumeLibrary()[0];
    // 旧规则的输出可通过固定摘要识别，仅在首次巡航时重新分析一次。
    if (model && primary && /工程定位偏向|已完成简历内容解析/.test(primary.summary)) {
      const analysis = await analyzeResumeContent(primary, model);
      if (!store.hasActiveSession(userId)) throw new Error('SESSION_ENDED');
      store.refreshResumeAnalysis(userId, primary.id, analysis);
    }
    const history = await store.listTasksByUser(userId, 2000);
    if (history.some(t => t.payload.cruise && t.status === 'RUNNING' && Date.parse(t.leaseUntil ?? '') > Date.now())) {
      return { pushedCount: 0, skippedCompanies: [], deferredQuietMode: false, locked: true };
    }
    const weights = await scoped.listPreferenceWeights();
    const allowed = (name: string) => {
      const weight = companyWeight(weights, name);
      return !weight || !isBlocked(weight);
    };
    const pending = history.filter(t => t.payload.cruise &&
      (t.status === 'QUEUED' || t.status === 'RUNNING' && Date.parse(t.leaseUntil ?? '') <= Date.now()));
    // 旧版搜索超时可能留下无推荐任务的已入库岗位，先按当前主简历补评。
    if (!pending.some(t => t.type === 'RECOMMEND_JOB')) {
      const profile = buildSearchProfile({ weights, preference: await scoped.getLatestPreference(), resume: await scoped.getLatestResume() });
      const known = await scoped.listRecommendations({ includeDismissed: true });
      if (known.filter(r => r.status === 'PENDING' || r.status === 'VIEWED').length < 3) {
        const seen = new Set(known.map(r => r.jobId));
        for (const task of history) {
          if (task.type !== 'RECOMMEND_JOB' || task.status !== 'SUCCEEDED' || !Array.isArray(task.payload.jobIds)) continue;
          const prior = task.payload.profile as typeof profile | undefined;
          if (prior?.resumeVersion === profile.resumeVersion && prior?.preferenceVersion === profile.preferenceVersion) {
            for (const id of task.payload.jobIds) if (typeof id === 'string') seen.add(id);
          }
        }
        const page = await store.recallJobsPage({ status: 'OPEN', limit: 10 }, userId,
          job => seen.has(job.id) || jobWeights(weights, job).some(isBlocked) ? -1 : scoreJobMatch(job, { profile }));
        const jobIds = page.items.filter(job => !seen.has(job.id) && !jobWeights(weights, job).some(isBlocked)).map(job => job.id);
        if (jobIds.length) {
          const digest = createHash('sha256').update(JSON.stringify([userId, profile, jobIds])).digest('hex');
          const prior = history.find(t => t.dedupeKey.startsWith('resume_match_' + digest));
          if (!prior || prior.status === 'CANCELLED') {
            pending.push(await scoped.createTask({
              type: 'RECOMMEND_JOB', sessionId: SYSTEM_BACKGROUND_SESSION_ID, reason: '按当前简历补评已核实岗位',
              payload: { cruise: true, profile, jobIds },
              dedupeKey: 'resume_match_' + digest + (prior ? '_' + prior.id : ''),
            }));
          }
        }
      }
    }
    // 无可用模型时只补评现有岗位，不启动依赖模型的采集任务。
    if (!model && !pending.some(t => t.type === 'RECOMMEND_JOB')) {
      return { pushedCount: 0, skippedCompanies: ['请配置模型'], deferredQuietMode: false };
    }
    // 优先完成已有采集与补评，不为每次定时触发重新请求模型。
    if (model && !pending.length) {
      const profile = buildSearchProfile({ preference: await scoped.getLatestPreference(), resume: await scoped.getLatestResume() });
      const role = classifyRole(profile.roles[0] ?? '') || profile.roles[0] || '未指定';
      const owner = createHash('sha256').update(userId).digest('hex');
      const states = store.getCruiseState(owner, role);
      const today = new Date(nowMs).setHours(0,0,0,0);
      const budget = Math.min(10, Math.floor(maxCompanies));
      const saved = states.find(s => s.company === '@plan' && s.checkedAt >= today);
      const invalidated = saved && history.some(t => t.type === 'SEARCH_JOB' && t.payload.cruise &&
        t.status === 'CANCELLED' && Date.parse(t.updatedAt) > saved.checkedAt && Date.parse(t.createdAt) >= saved.checkedAt);
      const prior = invalidated ? undefined : saved;
      const used = saved?.used ?? 0;
      const companies = (await store.listCompanies(10000)).filter(c => allowed(c.name));
      const checked = new Set(history.filter(t => t.type === 'SEARCH_JOB' && t.payload.cruise &&
        t.status !== 'CANCELLED' && Date.parse(t.updatedAt) >= today &&
        (t.payload.profile as typeof profile | undefined)?.roles?.[0] === profile.roles[0]).map(t => t.payload.company));
      if (used >= budget) return { pushedCount: 0, skippedCompanies: [], deferredQuietMode: false };
      const facts = store.listCompanyRoles();
      let plan = prior?.plan?.filter(allowed);
      if (prior && plan?.length === 0) {
        // 计划耗尽后仅补入新核实的同职能企业，沿用预算和冷却，不再发起模型探索。
        const fresh = new Set(facts.filter(r => r.observedAt > prior.checkedAt && r.role === role &&
          !(profile.experience >= 3 && (r.kind === '实习' || r.kind === '校招'))).map(r => r.company));
        plan = companies.filter(c => fresh.has(c.name) && c.status === 'VERIFIED' && !checked.has(c.name) &&
          !states.some(s => s.company === c.name && s.dueAt > nowMs)).slice(0, budget - used).map(c => c.name);
        if (!plan.length) return { pushedCount: 0, skippedCompanies: [], deferredQuietMode: false };
      }
      plan ??= (await planCruise(profile, companies.filter(c => !checked.has(c.name)),
        facts, states, model, nowMs, budget - used, weights)).map(c => c.name);
      if (!store.hasActiveSession(userId)) throw new Error('SESSION_ENDED');
      const company = companies.find(c => c.name === plan[0] && c.status === 'VERIFIED' && !checked.has(c.name));
      if (company) await new DefaultTaskGenerator(scoped).generateDefaultSearchTask(company, userId);
      store.saveCruiseState(owner, { role, company: '@plan', firstAt: prior?.firstAt ?? nowMs, checkedAt: nowMs,
        dueAt: today + 86400000, plan: plan.slice(1), used: used + Number(!!company) });
      if (!company) return { pushedCount: 0, skippedCompanies: [], deferredQuietMode: false };
    }
    const scheduler = new BackgroundScheduler({ store: scoped, model: model ?? {
      callModel: async () => { throw new Error('MODEL_NOT_CONFIGURED'); },
    }, recommendationOnly: !model });
    const current = await scheduler.step();
    if (!current) return { pushedCount: 0, skippedCompanies: [], deferredQuietMode: false };
    await store.appendEvent({ type: 'task.updated', entityKind: 'task', entityId: current.id,
      version: current.version, data: current, userId });
    const name = String(current.payload.company ?? current.type);
    logger.log('CRUISE', name, userId + ' ' + current.status + ' imported=' + (current.payload.importedCount ?? 0)
      + (current.error ? ' ' + current.error : ''));
    const pushedCount = current.type === 'RECOMMEND_JOB'
      ? (await scoped.listRecommendations()).filter(r => r.taskId === current.id).length : 0;
    return { pushedCount, skippedCompanies: current.status === 'SUCCEEDED' ? [] : [name + ' ' + current.status],
      deferredQuietMode: false };
  };

  app.post('/api/v1/cruise/trigger', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录后启动巡航'), 401);
    }
    if (activeCruiseUsers.has(user.id)) {
      return c.json(ok({ pushedCount: 0, skippedCompanies: [], deferredQuietMode: false, locked: true }));
    }
    activeCruiseUsers.add(user.id);
    try {
      const body = await c.req.json().catch(() => ({}));
      const parsed = cruiseTriggerInput.safeParse(body);
      const reason = parsed.success ? (parsed.data.reason ?? 'MANUAL') : 'MANUAL';

      const settings = await store.getCruiseSettings(user.id);
      const nowMs = options.nowProvider ? options.nowProvider() : Date.now();
      const nowDate = new Date(nowMs);
      const currentHour = nowDate.getHours();
      const inQuietHours =
        settings.quietStart > settings.quietEnd
          ? currentHour >= settings.quietStart || currentHour < settings.quietEnd
          : currentHour >= settings.quietStart && currentHour < settings.quietEnd;

      if (settings.quietModeEnabled && inQuietHours && reason === 'SCHEDULED') {
        return c.json(ok({ pushedCount: 0, skippedCompanies: [], deferredQuietMode: true }));
      }

      const maxCompanies = Math.max(
        1,
        Number(options.env?.CRUISE_MAX_COMPANIES ?? process.env.CRUISE_MAX_COMPANIES ?? 10) || 10,
      );
      const minScore = Math.max(
        0,
        Math.min(100, Number(options.env?.RECOMMEND_MIN_SCORE ?? process.env.RECOMMEND_MIN_SCORE ?? 75) || 75),
      );
      const cooldownMs = options.cruiseCooldownMs ?? 0;

      if (options.enableLiveSearch && !options.cruiseCrawler) {
        const model = resolveModelForUser(user.id, user.username);
        return c.json(ok(await runUserCruise(user.id, model, maxCompanies, nowMs)));
      }
      const firstDueCompany = await store.getNextCompanyToSearch(cooldownMs, nowMs);
      if (!firstDueCompany && reason === 'SCHEDULED') {
        return c.json(ok({ pushedCount: 0, skippedCompanies: [], deferredQuietMode: false }));
      }

      logger.log('CRUISE', `启动巡航 reason=${reason}`, `user=${user.username} maxCompanies=${maxCompanies}`);
      const session = await ensureDefaultSession(user.id);
    const task = await store.createTask(
      {
        sessionId: session.id,
        type: 'SEARCH_JOB',
        reason,
        payload: { maxCompanies, minScore, scannedCompanies: [], importedCount: 0, pushedCount: 0 },
      },
      user.id,
    );
    await store.updateTaskProgress(task.id, 'RUNNING', {});

    const skippedCompanies: string[] = [];
    const scannedCompanies: string[] = [];
    let importedCount = 0;
    const scannedAt = new Date(nowMs).toISOString();
    const seenCompanyIds = new Set<string>();
    for (let i = 0; i < maxCompanies; i += 1) {
      let company: CompanyDirectory | undefined;
      try {
        company = await store.getNextCompanyToSearch(cooldownMs, nowMs);
        if (!company || seenCompanyIds.has(company.id)) break;
        seenCompanyIds.add(company.id);
        scannedCompanies.push(company.name);

        if (options.cruiseCrawler) {
          const crawled = await options.cruiseCrawler({ company, userId: user.id, store });
          for (const item of crawled) {
            const jobId = randomUUID();
            const nowJob = new Date(nowMs).toISOString();
            await store.upsertJob(
              {
                ...item,
                id: jobId,
                version: 1,
                createdAt: nowJob,
                updatedAt: nowJob,
                contentHash: item.contentHash ?? `crawl:${user.id}:${company.name}:${item.title}:${jobId}`,
              },
              user.id,
            );
            importedCount += 1;
          }
        }
        await store.markCompanySearched(company.id, scannedAt);
        logger.log('CRAWL', `完成 ${company.name}`, `累计入库=${importedCount}`);
      } catch (err) {
        if (company) {
          await store.markCompanySearched(company.id, scannedAt).catch(() => {});
        }
        const msg = err instanceof Error ? err.message : String(err);
        logger.log('WARN', `跳过 ${company?.name ?? 'unknown'}`, msg);
        skippedCompanies.push(
          `${company?.name ?? 'unknown'}: ${msg}`,
        );
      }
    }

    const [pref, resume, openJobs, existingRecs] = await Promise.all([
      store.getLatestPreference(user.id),
      store.getLatestResume(user.id),
      store.recallJobs({ status: 'OPEN', limit: 100, offset: 0 }, user.id),
      store.listRecommendations({ includeDismissed: true }, user.id),
    ]);

    const weights = await store.listPreferenceWeights(user.id);
    const recommendedJobIds = new Set(existingRecs.map((r) => r.jobId));
    const prefText = (pref?.promptText ?? '').toLowerCase();
    const resumeText = (resume?.content ?? '').toLowerCase();
    const positiveTokens = Array.from(
      new Set(
        `${prefText} ${resumeText}`
          .split(/[\s,，、。；;：:/|()（）【】[\]]+/)
          .map((t) => t.trim())
          .filter((t) => t.length >= 2 && !['希望', '意向', '岗位', '城市', '薪资', '优先', '工作', '开发'].includes(t)),
      ),
    );

    const negativeSection = prefText.includes('排除') || prefText.includes('不看') || prefText.includes('减少推荐')
      ? prefText.slice(Math.max(prefText.indexOf('排除'), prefText.indexOf('不看'), prefText.indexOf('减少推荐')))
      : '';
    const negativeTokens = negativeSection
      .split(/[\s,，、。；;：:/|()（）【】[\]]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);

    const candidates: Array<{ job: (typeof openJobs)[number]; score: number; reason: string }> = [];
    for (const job of openJobs) {
      if (recommendedJobIds.has(job.id) || jobWeights(weights, job).some(isBlocked)) continue;
      const haystackTitle = job.title.toLowerCase();
      const haystackBody = `${job.title} ${job.company} ${job.text}`.toLowerCase();

      let score = positiveTokens.length > 0 ? 52 : 55;
      const matched: string[] = [];
      for (const tok of positiveTokens) {
        if (haystackTitle.includes(tok)) {
          score += 20;
          matched.push(tok);
        } else if (haystackBody.includes(tok)) {
          score += 12;
          matched.push(tok);
        }
      }
      for (const neg of negativeTokens) {
        if (haystackBody.includes(neg)) {
          score -= 35;
        }
      }
      score = Math.max(10, Math.min(98, score));
      if (score >= minScore) {
        candidates.push({
          job,
          score,
          reason: matched.length > 0 ? `匹配关键词：${matched.slice(0, 4).join('、')}` : '综合匹配度达标',
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    let pushedCount = 0;
    if (candidates.length > 0) {
      const top = candidates[0]!;
      const nowRec = new Date().toISOString();
      const rec = {
        id: randomUUID(),
        version: 1,
        createdAt: nowRec,
        updatedAt: nowRec,
        jobId: top.job.id,
        taskId: task.id,
        score: top.score,
        reason: top.reason,
        status: 'PENDING' as const,
      };
      await store.saveRecommendations([rec], user.id);
      await store.appendEvent({
        type: 'recommendation.created',
        entityKind: 'recommendation',
        entityId: rec.id,
        version: 1,
        data: rec,
        createdAt: nowRec,
        userId: user.id,
      });
      pushedCount = 1;
    }

    if (reason === 'SCHEDULED' && importedCount === 0 && pushedCount === 0) {
      await store.deleteTaskById(task.id);
    } else {
      await store.updateTaskProgress(task.id, 'SUCCEEDED', {
        scannedCompanies,
        importedCount,
        pushedCount,
        skippedCount: skippedCompanies.length,
      });
    }

      logger.log(
        'CRUISE',
        `巡航结束 reason=${reason}`,
        `user=${user.username} scanned=${scannedCompanies.length} imported=${importedCount} pushed=${pushedCount} skipped=${skippedCompanies.length}`,
      );

      return c.json(ok({ pushedCount, skippedCompanies, deferredQuietMode: false }));
    } finally {
      activeCruiseUsers.delete(user.id);
    }
  });

  app.get('/api/v1/recommendations', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(ok([]));
    }
    const recs = (await store.listRecommendations({}, user.id)).filter(rec => rec.status !== 'ACHIEVED');
    const enriched = await Promise.all(recs.map(async rec => {
      const job = await store.getJobById(rec.jobId, user.id);
      return { ...rec, job: job && { ...job, matchScore: rec.score } };
    }));
    return c.json(ok(enriched));
  });

  app.post('/api/v1/recommendations/dislike', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = dislikeInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', parsed.error.issues[0]?.message ?? '参数无效'), 400);
    }

    const jobIds = [...new Set(parsed.data.jobIds)];
    const active = new Set((await store.listRecommendations({}, user.id)).map(r => r.jobId));
    const dismissedCount = await store.dismissRecommendations(jobIds, user.id);
    const adjustments = [];
    for (const id of jobIds) {
      const job = await store.getJobById(id, user.id);
      if (!job) continue;
      if (active.has(id) && dismissedCount) adjustments.push({
        targetType: 'company' as const, targetKey: job.company, delta: -20, reason: parsed.data.reason ?? '不感兴趣',
      });
      const trait = parsed.data.reason?.trim();
      if (trait) adjustments.push({ targetType: 'trait' as const, targetKey: trait, delta: -25, reason: '不感兴趣' });
    }
    if (adjustments.length) await store.adjustPreferenceWeights(user.id, adjustments);
    const threshold = Math.max(
      1,
      Number(options.env?.NEGATIVE_REWRITE_THRESHOLD ?? process.env.NEGATIVE_REWRITE_THRESHOLD ?? 5) || 5,
    );
    const signalResult = await store.recordDislikeSignals(
      parsed.data.jobIds.map((jobId) => ({ jobId, reason: parsed.data.reason })),
      user.id,
      threshold,
    );

    const now = new Date().toISOString();
    let pref = await store.getLatestPreference(user.id);
    if (!pref) {
      pref = {
        id: randomUUID(),
        version: 1,
        createdAt: now,
        updatedAt: now,
        promptText: '',
      };
    }

    if (signalResult.rewritten) {
      const summary = Array.from(new Set(signalResult.reasons)).slice(0, 5).join('、') || '同类低匹配岗位';
      const nextText = pref.promptText
        ? `${pref.promptText}\n[负向偏好聚合]: 减少推荐（${summary}）`
        : `[负向偏好聚合]: 减少推荐（${summary}）`;
      pref = {
        ...pref,
        version: pref.version + 1,
        updatedAt: now,
        promptText: nextText,
      };
      await store.savePreference(pref, user.id);
      await store.appendEvent({
        type: 'preference.updated',
        entityKind: 'preference',
        entityId: pref.id,
        version: pref.version,
        data: pref,
        createdAt: now,
        userId: user.id,
      });
    }

    return c.json(
      ok({
        dismissedCount,
        pendingSignals: signalResult.pendingSignals,
        threshold: signalResult.threshold,
        rewritten: signalResult.rewritten,
        preference: pref,
      }),
    );
  });

  const resumeBaseDir = options.resumeDir ?? resolve('data/resumes');
  const sanitizeResumeItem = (item: ReturnType<SqliteStore['listResumeLibrary']>[number]) => {
    const { pdfPath: _pdfPath, ...publicItem } = item;
    return publicItem;
  };

  app.get('/api/v1/resumes', (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(ok([]));
    }
    return c.json(ok(store.listResumeLibrary(user.id).map(sanitizeResumeItem)));
  });

  app.post('/api/v1/resumes/upload', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录后再上传简历'), 401);
    }

    const contentType = c.req.header('content-type') ?? '';
    let fileName = 'resume.pdf';
    let pdfBuffer: Uint8Array | null = null;
    let extractedText = '';
    let fileSizeBytes = 0;

    if (contentType.includes('multipart/form-data')) {
      const formData = await c.req.formData().catch(() => null);
      const file = formData?.get('file');
      if (!file || typeof file === 'string') {
        return c.json(fail('INVALID_INPUT', '请上传有效的 PDF 简历文件'), 400);
      }
      fileName = file.name || 'resume.pdf';
      const arrBuf = await file.arrayBuffer();
      pdfBuffer = new Uint8Array(arrBuf);
      fileSizeBytes = pdfBuffer.byteLength;
      if (fileSizeBytes === 0 || fileSizeBytes > 15 * 1024 * 1024) {
        return c.json(fail('INVALID_INPUT', 'PDF 文件大小需在 1B 至 15MB 之间'), 400);
      }
      extractedText = await extractPdfText(pdfBuffer);
    } else {
      const body = (await c.req.json().catch(() => null)) as {
        fileName?: string;
        content?: string;
        pdfBase64?: string;
      } | null;
      if (!body || (!body.pdfBase64 && !body.content?.trim())) {
        return c.json(fail('INVALID_INPUT', '请提供 PDF 文件或简历文本'), 400);
      }
      fileName = (body.fileName || 'resume.pdf').trim();
      if (body.pdfBase64) {
        pdfBuffer = new Uint8Array(Buffer.from(body.pdfBase64, 'base64'));
        fileSizeBytes = pdfBuffer.byteLength;
        extractedText = body.content?.trim() || (await extractPdfText(pdfBuffer));
      } else {
        extractedText = body.content!.trim();
        fileSizeBytes = Buffer.byteLength(extractedText, 'utf8');
      }
    }

    const resumeId = randomUUID();
    let pdfPath: string | undefined;
    if (pdfBuffer) {
      const userDir = join(resumeBaseDir, user.id);
      mkdirSync(userDir, { recursive: true });
      pdfPath = join(userDir, `${resumeId}.pdf`);
      writeFileSync(pdfPath, pdfBuffer);
    }

    const userModel = resolveModelForUser(user.id, user.username);
    logger.log('MODEL', `分析上传简历 ${fileName}`, `user=${user.username} bytes=${fileSizeBytes}`);
    const analysis = await analyzeResumeContent(
      { fileName, content: extractedText || fileName },
      userModel,
    );

    const saved = await store.addResumeLibraryItem(
      {
        id: resumeId,
        fileName,
        fileSizeBytes,
        pdfPath,
        direction: analysis.direction,
        score: analysis.score,
        summary: analysis.summary,
        fitRoles: analysis.fitRoles,
        targetCompanies: analysis.targetCompanies,
        tags: analysis.tags,
        content: extractedText || `${fileName}\n${analysis.summary}`,
        makePrimary: true,
      },
      user.id,
    );

    return c.json(ok(sanitizeResumeItem(saved)));
  });

  app.get('/api/v1/resumes/:id/pdf', (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    const item = store.getResumeLibraryItem(c.req.param('id'), user.id);
    if (!item || !item.pdfPath || !existsSync(item.pdfPath)) {
      return c.json(fail('NOT_FOUND', '未找到对应 PDF 原件'), 404);
    }
    const data = readFileSync(item.pdfPath);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(item.fileName)}`,
        'Cache-Control': 'private, max-age=60',
      },
    });
  });

  app.post('/api/v1/resumes/reorder', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = resumeReorderInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', '排序参数无效'), 400);
    }
    const updated = await store.reorderResumeLibrary(parsed.data.orderedIds, user.id);
    return c.json(ok(updated.map(sanitizeResumeItem)));
  });

  app.post('/api/v1/resumes/:id/primary', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    try {
      const updated = await store.setPrimaryResume(c.req.param('id'), user.id);
      return c.json(ok(updated.map(sanitizeResumeItem)));
    } catch {
      return c.json(fail('NOT_FOUND', '未找到该简历'), 404);
    }
  });

  app.delete('/api/v1/resumes/:id', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    const res = await store.deleteResumeLibraryItem(c.req.param('id'), user.id);
    if (!res.deleted) {
      return c.json(fail('NOT_FOUND', '未找到该简历'), 404);
    }
    if (res.pdfPath && existsSync(res.pdfPath)) {
      try {
        unlinkSync(res.pdfPath);
      } catch {
        // Ignore file unlink errors
      }
    }
    return c.json(ok({ deleted: true as const, resumes: res.resumes.map(sanitizeResumeItem) }));
  });

  app.post('/api/v1/resumes/compare', async (c) => {
    const user = resolveUser(c.req.header('cookie'));
    if (user.id === GUEST_USER_ID) {
      return c.json(fail('UNAUTHENTICATED', '请先登录'), 401);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = resumeCompareInput.safeParse(body);
    if (!parsed.success) {
      return c.json(fail('INVALID_INPUT', '请选择两份有效简历进行对比'), 400);
    }
    const [idA, idB] = parsed.data.resumeIds;
    const itemA = store.getResumeLibraryItem(idA, user.id);
    const itemB = store.getResumeLibraryItem(idB, user.id);
    if (!itemA || !itemB) {
      return c.json(fail('NOT_FOUND', '对比简历不存在'), 404);
    }
    const pubA = sanitizeResumeItem(itemA);
    const pubB = sanitizeResumeItem(itemB);
    const userModel = resolveModelForUser(user.id, user.username);
    const comparison = await compareTwoResumes(pubA, pubB, userModel);
    return c.json(ok({ resumeA: pubA, resumeB: pubB, ...comparison }));
  });

  return app;
}

