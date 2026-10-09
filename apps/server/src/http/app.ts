import { registerApplicationV2Routes } from './application-v2.js';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { serveStatic } from '@hono/node-server/serve-static';
import type { CareerService } from '../../../../packages/application/src/services/career.js';
import { meta, now } from '../../../../packages/application/src/services/career.js';
import { command } from '../../../../packages/contracts/src/common/index.js';
import {
  modelConfigurationInput,
  type ModelConfiguration,
} from '../../../../packages/contracts/src/api/index.js';
import { DomainError } from '../../../../packages/domain/src/common.js';
import type { Scheduler } from '../scheduler/index.js';
import type { AgentEvents } from '../../../../packages/infrastructure/src/ag-ui/index.js';
import type { ModelPort } from '../../../../packages/application/src/ports/model.js';
import type { NotificationService } from '../../../../packages/application/src/services/notifications.js';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function createApp(options: {
  service: CareerService;
  scheduler: Scheduler;
  events: AgentEvents;
  model: ModelPort;
  notifications: NotificationService;
  origins: string[];
  rootToken: string;
  webRoot?: string;
  remoteAddress?: (c: unknown) => string;
  backup: () => Promise<string>;
  configureModel?: (config: ModelConfiguration) => void | Promise<void>;
  modelConnection?: () => { modelReady: boolean; modelError?: string };
  logError?: (code: string) => void;
}) {
  const { service: s, scheduler, events, model, notifications } = options;
  type Variables = { deviceId: string };
  const app = new Hono<{ Variables: Variables }>();
  const pairing = new Map<string, { expires: number; attempts: number }>();
  const issued = new Map<string, number>();
  const result = (data: unknown) => ({ ok: true, data, requestId: randomUUID() });
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && !options.origins.includes(origin))
      return c.json(
        {
          ok: false,
          error: { code: 'ORIGIN_DENIED', message: '请配置允许访问的客户端地址', retryable: false },
          requestId: randomUUID(),
        },
        403,
      );
    await next();
  });
  app.use(
    '/api/*',
    cors({
      origin: options.origins,
      allowHeaders: ['Content-Type', 'Authorization'],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
    }),
  );
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'OPTIONS') return next();
    if (Number(c.req.header('content-length') ?? 0) > 1000000)
      return c.json(result({ error: '请求过大' }), 413);
    if (
      ['/api/v1/devices/bootstrap', '/api/v1/devices/pair', '/api/v1/system/health'].includes(
        c.req.path,
      )
    )
      return next();
    const token = c.req.header('authorization')?.replace(/^Bearer /, '') ?? '';
    const device = s.store.list('device').find((d) => !d.revoked && d.tokenHash === hash(token));
    if (!device)
      return c.json(
        {
          ok: false,
          error: { code: 'DEVICE_REQUIRED', message: '请连接或配对个人实例', retryable: false },
          requestId: randomUUID(),
        },
        401,
      );
    c.set('deviceId', device.id);
    if (Date.now() - Date.parse(device.lastSeenAt) > 20000)
      s.store.put('device', { ...device, lastSeenAt: now() }, '');
    await next();
  });
  app.onError((error, c) => {
    const known = error instanceof DomainError;
    const status = known ? error.status : error instanceof z.ZodError ? 400 : 500;
    options.logError?.(
      known ? error.code : error instanceof z.ZodError ? 'INVALID_INPUT' : 'INTERNAL_ERROR',
    );
    return c.json(
      {
        ok: false,
        error: {
          code: known
            ? error.code
            : error instanceof z.ZodError
              ? 'INVALID_INPUT'
              : 'INTERNAL_ERROR',
          message: known
            ? error.message
            : error instanceof z.ZodError
              ? error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；')
              : '请求失败，请查看服务状态',
          retryable: status >= 500,
          ...(known && error.currentVersion ? { currentVersion: error.currentVersion } : {}),
        },
        requestId: randomUUID(),
      },
      status as 400,
    );
  });
  app.get('/api/v1/system/health', (c) =>
    c.json(
      result({
        ready: true,
        modelConfigured: model.configured,
        ...options.modelConnection?.(),
        processId: process.pid,
      }),
    ),
  );
  app.post('/api/v1/system/model', async (c) => {
    if (!options.configureModel)
      throw new DomainError('CONFIG_UNAVAILABLE', '当前实例未开放模型设置', 503);
    const config = modelConfigurationInput.parse(await c.req.json());
    await options.configureModel(config);
    return c.json(
      result({
        modelConfigured: model.configured,
        ...options.modelConnection?.(),
        model: config.model,
        baseUrl: config.baseUrl,
      }),
    );
  });
  app.post('/api/v1/devices/bootstrap', async (c) => {
    const remote = options.remoteAddress?.(c) ?? '127.0.0.1';
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote))
      throw new DomainError('LOCAL_ONLY', '请先在本机生成配对码', 403);
    const input = z
      .object({ kind: z.enum(['WEB', 'WINDOWS']).default('WEB') })
      .parse(await c.req.json());
    const token = input.kind === 'WINDOWS' ? `${options.rootToken}:desktop` : options.rootToken;
    let d = s.store.list('device').find((d) => d.tokenHash === hash(token));
    if (!d || d.revoked)
      d = s.store.put('device', {
        ...meta(),
        name: input.kind === 'WINDOWS' ? '本机 Windows' : '本机浏览器',
        kind: input.kind,
        tokenHash: hash(token),
        revoked: false,
        lastSeenAt: now(),
      });
    return c.json(result({ token, deviceId: d.id }));
  });
  app.post('/api/v1/devices/pair-code', (c) => {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    pairing.clear();
    pairing.set(code, { expires: Date.now() + 300000, attempts: 0 });
    return c.json(result({ code, expiresAt: new Date(Date.now() + 300000).toISOString() }));
  });
  app.post('/api/v1/devices/pair', async (c) => {
    const remote = options.remoteAddress?.(c) ?? '127.0.0.1';
    const attempts = issued.get(remote) ?? 0;
    if (attempts >= 10) throw new DomainError('PAIR_LIMIT', '配对尝试过多，请重新生成配对码', 429);
    issued.set(remote, attempts + 1);
    const input = z
      .object({
        code: z.string(),
        name: z.string().max(100),
        kind: z.enum(['WEB', 'WINDOWS']).default('WEB'),
      })
      .parse(await c.req.json());
    const p = pairing.get(input.code);
    if (!p || p.expires < Date.now()) throw new DomainError('PAIR_EXPIRED', '配对码错误或已过期');
    pairing.delete(input.code);
    issued.clear();
    const token = randomBytes(32).toString('hex');
    const d = s.store.put('device', {
      ...meta(),
      name: input.name,
      kind: input.kind,
      tokenHash: hash(token),
      revoked: false,
      lastSeenAt: now(),
    });
    return c.json(result({ token, deviceId: d.id }));
  });
  app.get('/api/v1/devices', (c) =>
    c.json(result(s.store.list('device').map(({ tokenHash, ...d }) => d))),
  );
  app.post('/api/v1/devices/:id/revoke', async (c) => {
    const cmd = command.parse(await c.req.json());
    const saved = s.store.once(
      `command:${cmd.operationId}`,
      { target: c.req.param('id'), input: cmd },
      () => {
        const d = s.require('device', c.req.param('id'));
        return s.store.put('device', { ...d, revoked: true });
      },
    );
    return c.json(result(saved));
  });
  app.post('/api/v1/devices/presence', async (c) => {
    const input = z.object({ subjectId: z.string().optional() }).parse(await c.req.json());
    const d = s.require('device', c.get('deviceId'));
    s.store.put('device', { ...d, currentSubjectId: input.subjectId, lastSeenAt: now() }, '');
    return c.json(result({ updated: true }));
  });
  app.get('/api/v1/system/state', (c) =>
    c.json(
      result({
        ...s.snapshot(),
        ...(s.applicationV2 ? { applicationV2: s.applicationV2.state() } : {}),
        modelConfigured: model.configured,
        ...options.modelConnection?.(),
      }),
    ),
  );
  app.get('/api/v1/sync', (c) => {
    const after = Number(c.req.query('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0)
      throw new DomainError('INVALID_CURSOR', '无效同步游标');
    return c.json(result(s.store.events(after)));
  });
  app.get('/api/v1/runs/:id/events', (c) =>
    streamSSE(c, async (stream) => {
      const run = s.require('run', c.req.param('id'));
      for (const step of s.store.list('step').filter((x) => x.runId === run.id))
        await stream.writeSSE({
          event: 'agent',
          data: JSON.stringify({
            type: 'CUSTOM',
            name: 'persisted-step',
            value: step,
            runId: run.id,
            threadId: run.sessionId,
          }),
        });
      await stream.writeSSE({
        event: 'agent',
        data: JSON.stringify({
          type: 'CUSTOM',
          name: 'message-snapshot',
          value: { text: events.snapshot(run.id) },
          runId: run.id,
          threadId: run.sessionId,
        }),
      });
      const queue: unknown[] = [];
      const off = events.subscribe((e) => {
        if (e.runId === run.id) queue.push(e);
      });
      stream.onAbort(off);
      try {
        while (!stream.aborted) {
          while (queue.length)
            await stream.writeSSE({ event: 'agent', data: JSON.stringify(queue.shift()) });
          if (s.require('run', run.id).status !== 'RUNNING') break;
          await stream.sleep(200);
        }
      } finally {
        off();
      }
    }),
  );
  app.post('/api/v1/triggers/scan', async (c) => {
    const cmd = command.parse(await c.req.json());
    return c.json(result(await scheduler.scan()));
  });
  app.post('/api/v1/system/backup', async (c) => c.json(result({ path: await options.backup() })));
  app.get('/api/v1/notifications/deliveries', (c) =>
    c.json(result(notifications.claim(c.get('deviceId')))),
  );
  app.post('/api/v1/notifications/deliveries/:id', async (c) => {
    const input = z.object({ sent: z.boolean() }).parse(await c.req.json());
    return c.json(
      result(notifications.acknowledge(c.req.param('id'), c.get('deviceId'), input.sent)),
    );
  });
  const routes: Array<[string, string]> = [
    ['profile/import', 'profile.import'],
    ['profile/confirm', 'profile.confirm'],
    ['jobs/import', 'job.import'],
    ['opportunities/:id/feedback', 'opportunity.feedback'],
    ['opportunities/:id/prepare', 'preparation.prepare'],
    ['artifacts/:id/edit', 'artifact.edit'],
    ['preparations/:id/open', 'preparation.open'],
    ['applications/:id/follow-up', 'application.follow-up'],
    ['applications/:id/offers', 'offer.create'],
    ['interactions/:id/respond', 'interaction.respond'],
    ['sessions/messages', 'message.send'],
    ['tasks/:id/cancel', 'task.cancel'],
    ['tasks/:id/retry', 'task.retry'],
    ['profile/proposals/:id/undo', 'proposal.undo'],
    ['opportunities/feedback/:id/undo', 'feedback.undo'],
    ['notifications/policy', 'policy.update'],
    ['notifications/:id/read', 'notification.read'],
    ['triggers/:id/update', 'trigger.update'],
  ];
  for (const [path, action] of routes)
    app.post(`/api/v1/${path}`, async (c) => {
      const cmd = command.parse(await c.req.json());
      if (action === 'interaction.respond' && s.applicationV2?.repository.get('card', c.req.param('id')!)) return c.json(result(s.applicationV2.respond(c.req.param('id')!, cmd)));
      return c.json(result(s.execute(action, c.req.param('id'), cmd)));
    });
  registerApplicationV2Routes(app, s);
  const lists = {
    jobs: 'job',
    opportunities: 'opportunity',
    preparations: 'preparation',
    artifacts: 'artifact',
    applications: 'application',
    offers: 'offer',
    sessions: 'session',
    tasks: 'task',
    runs: 'run',
    interactions: 'card',
    notifications: 'notification',
    triggers: 'triggerRule',
  } as const;
  for (const [route, kind] of Object.entries(lists)) {
    app.get(`/api/v1/${route}`, (c) => c.json(result(s.store.list(kind))));
    app.get(`/api/v1/${route}/:id`, (c) => c.json(result(s.require(kind, c.req.param('id')))));
  }
  app.get('/api/v1/profile', (c) => c.json(result(s.profile())));
  if (options.webRoot) {
    app.use('/*', serveStatic({ root: options.webRoot }));
    app.get('*', serveStatic({ root: options.webRoot, path: 'index.html' }));
  }
  return app;
}
