import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { resolve, join } from 'node:path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  unlinkSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { SqliteStore } from '../../../../packages/infrastructure/src/sqlite/repositories/store.js';
import { CareerService } from '../../../../packages/application/src/services/career.js';
import { TanStackModel } from '../../../../packages/infrastructure/src/model/tanstack.js';
import { GreenhouseSource } from '../../../../packages/infrastructure/src/sources/greenhouse.js';
import { PlaywrightBrowser } from '../../../../packages/infrastructure/src/browser/playwright.js';
import { ChromeResumeRenderer } from '../../../../packages/infrastructure/src/browser/resume-renderer.js';
import { SqliteApplicationRepository } from '../../../../packages/infrastructure/src/sqlite/repositories/application-v2.js';
import { ApplicationV2Service } from '../../../../packages/application/src/services/application-v2.js';
import { ToolRegistry } from '../../../../packages/agent/src/tools/index.js';
import { AgentRuntime } from '../../../../packages/agent/src/runtime/index.js';
import { AgentEvents } from '../../../../packages/infrastructure/src/ag-ui/index.js';
import { NotificationService } from '../../../../packages/application/src/services/notifications.js';
import { Scheduler } from '../scheduler/index.js';
import { createApp } from '../http/app.js';
import { createLogger } from './logging.js';
import {
  modelConfigurationInput,
  type ModelConfiguration,
} from '../../../../packages/contracts/src/api/index.js';

export async function startServer() {
  if (existsSync('.env')) loadEnvFile('.env');
  const data = resolve(process.env.DATA_DIR ?? 'data');
  mkdirSync(data, { recursive: true });
  const log = createLogger(data);
  const lock = join(data, 'instance.lock');
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {}
    if (alive) throw new Error('这份数据已有服务实例运行');
    unlinkSync(lock);
  }
  const handle = openSync(lock, 'wx');
  writeFileSync(handle, String(process.pid));
  closeSync(handle);
  const tokenPath = join(data, 'local-token');
  const rootToken = existsSync(tokenPath)
    ? readFileSync(tokenPath, 'utf8')
    : randomBytes(32).toString('hex');
  if (!existsSync(tokenPath)) writeFileSync(tokenPath, rootToken, { mode: 0o600 });
  const store = new SqliteStore(join(data, 'app.sqlite'));
  const service = new CareerService(store);
  if (process.env.SOURCE_ENABLED === '0') {
    const rule = store.list('triggerRule').find((r) => r.kind === 'SOURCE');
    if (rule) store.put('triggerRule', { ...rule, enabled: false }, '');
  }
  const modelPath = join(data, 'model.json');
  const savedModel: Partial<ModelConfiguration> = existsSync(modelPath)
    ? modelConfigurationInput.parse(JSON.parse(readFileSync(modelPath, 'utf8')))
    : {};
  const model = new TanStackModel({
    ...savedModel,
    key: process.env.MODEL_API_KEY?.trim() || savedModel.key,
    model: process.env.MODEL_NAME?.trim() || savedModel.model,
    baseUrl: process.env.MODEL_BASE_URL ?? savedModel.baseUrl ?? 'https://api.openai.com/v1',
  });
  const source = new GreenhouseSource();
  const repository = await SqliteApplicationRepository.create(store, join(data, 'backups', `before-v2-${Date.now()}.sqlite`));
  const renderer = new ChromeResumeRenderer();
  const browser: PlaywrightBrowser = new PlaywrightBrowser(data, async (file, signal) => application.resolveFile(file, signal));
  const application: ApplicationV2Service = new ApplicationV2Service(service, repository, browser, renderer,
    ['boards.greenhouse.io', 'job-boards.greenhouse.io', ...(process.env.APPLICATION_ALLOWED_HOSTS?.split(',').map(h => h.trim()).filter(Boolean) ?? [])], 'REVALIDATE_UNCHANGED');
  const events = new AgentEvents();
  const tools = new ToolRegistry(service, source);
  const runtime = new AgentRuntime(service, model, tools, (run, session, event) =>
    events.emit(run, session, event),
  );
  const notifications = new NotificationService(service);
  const scheduler = new Scheduler(
    runtime,
    service,
    source,
    process.env.SOURCE_BOARD ?? 'anthropic',
    notifications,
    () => model.ready,
  );
  const port = Number(process.env.PORT ?? 4317),
    host = process.env.HOST ?? '127.0.0.1';
  const origins = (
    process.env.ALLOWED_ORIGINS ??
    `http://localhost:${port},http://127.0.0.1:${port},http://localhost:5173,http://127.0.0.1:5173`
  )
    .split(',')
    .map((x) => x.trim());
  const app = createApp({
    service,
    scheduler,
    events,
    model,
    modelConnection: () => ({ modelReady: model.ready, modelError: model.connectionError }),
    notifications,
    rootToken,
    logError: (code) => log('ERROR', 'http.error', { code }),
    configureModel: async (config) => {
      const candidate = new TanStackModel(config);
      await candidate.validateConnection();
      writeFileSync(modelPath, JSON.stringify(config), { mode: 0o600 });
      model.configure(config);
      model.ready = true;
    },
    origins,
    webRoot: process.env.PAOCHI_WEB_ROOT ?? (existsSync('dist/web') ? 'dist/web' : undefined),
    remoteAddress: (c) => getConnInfo(c as Parameters<typeof getConnInfo>[0]).remote.address ?? '',
    backup: async () => {
      const path = join(data, 'backups', `paochi-${Date.now()}.sqlite`);
      await store.backup(path);
      return path;
    },
  });
  let readyResolve: () => void = () => {};
  let readyReject: (error: Error) => void = () => {};
  const listening = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
    log('INFO', 'server.started', { host, port: info.port, modelConfigured: model.configured });
    console.log(
      `泡池求职 Agent http://${host}:${info.port} · 模型${model.configured ? '已配置' : '待配置'}`,
    );
    readyResolve();
  });
  server.once('error', (error) => {
    store.close();
    log('ERROR', 'server.listen_failed');
    if (existsSync(lock) && readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock);
    readyReject(error);
  });
  await listening;
  scheduler.start();
  if (model.configured) void model.validateConnection().catch(() => {});
  const backupTimer = setInterval(
    () =>
      void store
        .backup(join(data, 'backups', `daily-${new Date().toISOString().slice(0, 10)}.sqlite`))
        .catch(() => console.error('每日备份失败')),
    86400000,
  );
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    clearInterval(backupTimer);
    await scheduler.stop();
    await browser.close();
    await renderer.close();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    log('INFO', 'server.stopped');
    if (existsSync(lock) && readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock);
  };
  process.on('SIGINT', () => void close().then(() => process.exit(0)));
  process.on('SIGTERM', () => void close().then(() => process.exit(0)));
  return { server, close, service, browser, application, tools };
}
if (process.env.PAOCHI_SERVER_IMPORT !== '1')
  void startServer().catch((e) => {
    console.error(e instanceof Error ? e.message : '服务启动失败');
    process.exitCode = 1;
  });
