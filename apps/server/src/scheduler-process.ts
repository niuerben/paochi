import { fork, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import type { ModelPortOptions } from '@paochi/contracts';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { ModelPort } from '../../../packages/infrastructure/src/model.js';
import { BackgroundScheduler, MainScheduler } from './scheduler.js';
import type { AgentReply, AgentRequest } from './agent-process.js';

import { createServer, Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';

type AgentChannel = ChildProcess | Socket;
type AgentCommand = AgentRequest | { id: string; stop: string };
const roles = ['main', 'background'] as const;

// Compute after loading .env. Independent checkouts and test databases must not mix.
export const agentPipe = () => {
  const db = resolve(process.env.PAOCHI_DB_PATH ?? 'data/app.sqlite');
  const name = 'paochi-' + createHash('sha256').update(homedir() + db).digest('hex').slice(0, 24);
  if (process.platform === 'win32') return '\\\\.\\pipe\\' + name;
  if (process.platform === 'linux') return '\0' + name;
  return resolve(dirname(db), name + '.sock');
};

function listenForAgents(channels: Map<string, AgentChannel>,
  receive: (channel: AgentChannel, reply: AgentReply) => void,
  disconnect: (channel: AgentChannel) => void) {
  const server = createServer(socket => {
    let role: string | undefined;
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      if (!role || channels.get(role) !== socket) return;
      channels.delete(role);
      disconnect(socket);
      console.info('[API]', role, '已断开');
    });
    createInterface({ input: socket }).on('error', () => socket.destroy()).on('line', line => {
      try {
        const message = JSON.parse(line);
        if (role) return receive(socket, message);
        if (!roles.includes(message.role) || channels.has(message.role)) {
          socket.destroy();
          return;
        }
        role = String(message.role);
        channels.set(role, socket);
        socket.write('{"ready":true}\n');
        console.info('[API]', role, '已连接', message.pid);
      } catch { socket.destroy(); }
    });
  });
  return server.listen(agentPipe());
}

export async function startAgentProcesses(store: SqliteStore, apiOnly = false) {
  const stopping = new Map<string, Promise<void>>();
  const online = new Set<string>();
  const pending = new Map<string, { child: AgentChannel; resolve(reply: AgentReply): void }>();
  const channels = new Map<string, AgentChannel>();
  const receive = (child: AgentChannel, reply: AgentReply) => {
    const request = pending.get(reply.id);
    if (request?.child !== child) return;
    pending.delete(reply.id);
    request.resolve(reply);
  };
  const disconnect = (child: AgentChannel) => {
    for (const [id, request] of pending) {
      if (request.child === child) receive(child, { id, status: 503, body: '' });
    }
  };
  const server = apiOnly ? listenForAgents(channels, receive, disconnect) : undefined;
  const children = apiOnly ? [] : roles.map(role => {
    const child = fork(fileURLToPath(new URL('./agent-process.ts', import.meta.url)), [role], {
      execArgv: ['--import', 'tsx'], windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced',
    });
    createInterface({ input: child.stdout! }).on('line', line => console.log('[' + role + ']', line));
    createInterface({ input: child.stderr! }).on('line', line => console.error('[' + role + ']', line));
    return child;
  });
  let closing = false;
  const expiry = setInterval(() => {
    for (const userId of online) {
      if (!store.hasActiveSession(userId)) void stopUserAgents(userId);
    }
  }, 1000);
  const close = () => {
    if (closing) return;
    closing = true;
    clearInterval(expiry);
    server?.close();
    for (const channel of channels.values()) if (channel instanceof Socket) channel.destroy();
    for (const child of children) if (child.connected) child.kill();
  };
  process.once('exit', close);
  await Promise.all(children.map((child, i) => new Promise<void>((ready, reject) => {
    const timer = setTimeout(() => reject(new Error('AGENT_START_TIMEOUT')), 15_000);
    child.on('error', reject);
    child.once('exit', () => {
      clearTimeout(timer);
      channels.delete(roles[i]);
      if (!closing) console.error('[Agent] unexpected exit', roles[i]);
      reject(new Error('AGENT_START_FAILED'));
      disconnect(child);
    });
    child.on('message', (reply: AgentReply | { ready: true }) => {
      if ('ready' in reply) {
        clearTimeout(timer);
        channels.set(roles[i], child);
        ready();
      } else receive(child, reply);
    });
  }))).catch(error => { close(); throw error; });

  const sendAgentMessage = (child: AgentChannel | undefined, message: AgentCommand) =>
    new Promise<AgentReply>(resolveReply => {
      const unavailable = { id: message.id, status: 503, body: '' };
      if (!child || (child instanceof Socket ? !child.writable : !child.connected)) return resolveReply(unavailable);
      pending.set(message.id, { child, resolve: resolveReply });
      const sent = (error?: Error | null) => { if (error) receive(child, unavailable); };
      if (child instanceof Socket) {
        const payload = 'body' in message ? { ...message, body: Buffer.from(message.body).toString('base64') } : message;
        child.write(JSON.stringify(payload) + '\n', sent);
      } else child.send(message, sent);
    });

  async function stopUserAgents(userId: string) {
    online.delete(userId);
    const existing = stopping.get(userId);
    if (existing) return existing;
    const stopped = Promise.all(roles.map(role => sendAgentMessage(channels.get(role), { id: randomUUID(), stop: userId })))
      .then(() => store.cancelUserTasks(userId))
      .finally(() => stopping.delete(userId));
    stopping.set(userId, stopped);
    return stopped;
  }

  async function dispatchAgentRequest(request: Omit<AgentRequest, 'id'>) {
    const { user, path } = request;
    if (stopping.has(user.id) || !store.hasActiveSession(user.id)) {
      return Response.json({ ok: false, error: { code: 'UNAUTHENTICATED', message: '请先登录', retryable: false },
        requestId: randomUUID() }, { status: 401 });
    }
    online.add(user.id);
    const child = channels.get(path === '/api/v1/cruise/trigger' ? 'background' : 'main');
    const { status, body: result } = await sendAgentMessage(child, { ...request, id: randomUUID() });
    return new Response(result || JSON.stringify({ ok: false, requestId: randomUUID(), error: {
      code: status === 401 ? 'UNAUTHENTICATED' : 'AGENT_UNAVAILABLE',
      message: status === 401 ? '登录已失效' : 'Agent 暂不可用', retryable: status === 503,
    } }), { status, headers: { 'content-type': 'application/json; charset=UTF-8' } });
  }
  for (const user of store.listUsers()) {
    if (store.hasActiveSession(user.id)) online.add(user.id);
    else store.cancelUserTasks(user.id);
  }
  return { dispatchAgentRequest, stopUserAgents, close, pids: children.map(child => child.pid) };
}

const methods = [
  'createTask', 'claimTask', 'claimNextTask', 'getQueueDepth', 'renewLease', 'getTask', 'getRun',
  'getLatestRun', 'saveCheckpoint', 'getLatestCheckpoint', 'getToolExecution', 'saveToolExecution', 'commitTask',
  'saveJobBatch', 'getJobBatch', 'getJobBatches', 'getJobExport', 'saveJobExport',
  'lookupCompany', 'registerCompany', 'listCompanies', 'getNextCompanyToSearch', 'getLatestPreference', 'savePreference', 'listPreferenceWeights', 'adjustPreferenceWeights', 'getLatestResume', 'saveResume',
  'upsertJob', 'recallJobs', 'getJobById', 'saveRecommendations', 'listRecommendations', 'updateRecommendationStatus',
] as const;
type StoreMethod = typeof methods[number];
type Options = { databasePath?: string; modelOptions: ModelPortOptions; pollIntervalMs?: number; idleTimeoutMs?: number };
type Request = { kind: 'store'; id: string; method: StoreMethod; args: unknown[] };
type Reply = { kind: 'reply'; id: string; value?: unknown; error?: string };
type WorkerMessage = Request | { kind: 'ready' } | { kind: 'startup-error'; error: string };

/** 一个宿主持有 SQLite 写入权，后台 Agent 通过本地 IPC 调用同一仓储。 */
export async function startSchedulers(options: Options) {
  const databasePath = resolve(options.databasePath ?? 'data/app.sqlite');
  mkdirSync(dirname(databasePath), { recursive: true });
  const lockPath = resolve(dirname(databasePath), 'instance.lock');
  // 独立锁文件上的排他事务由 OS 在进程退出时释放，不影响业务库事务。
  const lock = new DatabaseSync(lockPath);
  try { lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE; PRAGMA user_version = 1;'); }
  catch (error) { lock.close(); throw error; }
  let store: SqliteStore | undefined;
  let background: ChildProcess | undefined;
  let main: MainScheduler | undefined;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await main?.stop();
    if (background && background.exitCode === null && background.signalCode === null) {
      const child = background;
      await new Promise<void>(resolveExit => {
        const timer = setTimeout(() => { child.kill(); }, 5000);
        child.once('exit', () => { clearTimeout(timer); resolveExit(); });
        if (child.connected) child.send({ kind: 'stop' }, error => { if (error) child.kill(); });
        else child.kill();
      });
    }
    store?.close();
    lock.exec('ROLLBACK');
    lock.close();
  };
  try {
    store = new SqliteStore(databasePath);
    // The standalone scheduler only owns unassigned tasks. Account tasks
    // must go through the authenticated server and its per-user workers.
    const ownedStore = store.forUser('default');
    main = new MainScheduler({ store: ownedStore, model: new ModelPort(options.modelOptions), pollIntervalMs: options.pollIntervalMs });
    background = fork(fileURLToPath(import.meta.url), ['--background'], {
      execArgv: ['--import', 'tsx'], windowsHide: true,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'], serialization: 'advanced',
    });
    const child = background;
    child.on('message', (message: WorkerMessage) => {
      if (message?.kind !== 'store' || typeof message.id !== 'string') return;
      const reply = (data: Reply) => { if (child.connected) child.send(data, () => {}); };
      if (!methods.includes(message.method) || !Array.isArray(message.args)) {
        reply({ kind: 'reply', id: message.id, error: 'STORE_METHOD_NOT_ALLOWED' }); return;
      }
      const method = ownedStore[message.method] as (...args: unknown[]) => Promise<unknown>;
      void Promise.resolve().then(() => method.apply(ownedStore, message.args)).then(
        value => reply({ kind: 'reply', id: message.id, value }),
        error => reply({ kind: 'reply', id: message.id, error: error instanceof Error ? error.message : 'STORE_FAILED' }),
      );
    });
    await new Promise<void>((ready, reject) => {
      const timeout = setTimeout(() => finish(new Error('BACKGROUND_START_TIMEOUT')), 15_000);
      const onExit = () => finish(new Error('BACKGROUND_START_FAILED'));
      const onMessage = (message: WorkerMessage) => {
        if (message?.kind === 'ready') finish();
        if (message?.kind === 'startup-error') finish(new Error(message.error));
      };
      const finish = (error?: Error) => {
        clearTimeout(timeout); child.off('exit', onExit); child.off('error', finish); child.off('message', onMessage);
        if (error) reject(error); else ready();
      };
      child.once('exit', onExit); child.once('error', finish); child.on('message', onMessage);
      child.send({ kind: 'start', options }, error => { if (error) finish(error); });
    });
    main.start();
    return { store, background: child, mainScheduler: main, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function runBackgroundProcess(): void {
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const store = new Proxy({}, {
    get: (_target, key) => {
      if (!methods.includes(key as StoreMethod)) return undefined;
      return (...args: unknown[]) => new Promise((resolveCall, reject) => {
        if (!process.connected || !process.send) { reject(new Error('STORE_DISCONNECTED')); return; }
        const id = randomUUID();
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('STORE_RPC_TIMEOUT')); }, 10_000);
        pending.set(id, { resolve: resolveCall, reject, timer });
        process.send({ kind: 'store', id, method: key, args }, error => {
          if (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      });
    },
  }) as SqliteStore;
  let scheduler: BackgroundScheduler | undefined;
  process.on('message', (message: Reply | { kind: 'start'; options: Options } | { kind: 'stop' }) => {
    if (message?.kind === 'reply') {
      const entry = pending.get(message.id);
      if (!entry) return;
      clearTimeout(entry.timer); pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.value);
    } else if (message?.kind === 'start' && !scheduler) {
      try {
        scheduler = new BackgroundScheduler({ store, model: new ModelPort(message.options.modelOptions),
          idleTimeoutMs: message.options.idleTimeoutMs, pollIntervalMs: message.options.pollIntervalMs });
        scheduler.start(); process.send?.({ kind: 'ready' });
      } catch (error) {
        process.send?.({ kind: 'startup-error', error: error instanceof Error ? error.message : 'BACKGROUND_START_FAILED' });
      }
    } else if (message?.kind === 'stop') {
      void Promise.resolve(scheduler?.stop()).then(() => process.disconnect?.());
    }
  });
  process.once('disconnect', () => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('STORE_DISCONNECTED')); }
    pending.clear();
    void scheduler?.stop();
    process.exit(0);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--background')) runBackgroundProcess();
  else {
    const protocol = process.env.MODEL_PROTOCOL ?? 'Response';
    if (!['Response', 'Chat-Completetions', 'Anthropic Messeages'].includes(protocol)
      || !process.env.MODEL_BASE_URL || !process.env.MODEL_API_KEY || !process.env.MODEL_NAME) {
      throw new Error('请设置 MODEL_PROTOCOL、MODEL_BASE_URL、MODEL_API_KEY、MODEL_NAME 后启动调度进程。');
    }
    const host = await startSchedulers({ databasePath: process.env.PAOCHI_DATABASE_PATH,
      modelOptions: { protocol: protocol as ModelPortOptions['protocol'], base_url: process.env.MODEL_BASE_URL,
        api_key: process.env.MODEL_API_KEY, model: process.env.MODEL_NAME } });
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void host.stop().then(() => process.exit(0)); });
    host.background.once('exit', (code, signal) => console.error('[BackgroundScheduler] exited', { code, signal }));
    console.info('[Schedulers] started', { mainPid: process.pid, backgroundPid: host.background.pid });
  }
}
