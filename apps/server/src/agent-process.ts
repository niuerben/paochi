import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { resolve } from 'node:path';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { agentPipe } from './scheduler-process.js';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { createServerApp } from './http/app.js';
import { createServerLogger } from './logger.js';

type User = { id: string; username: string };
export type AgentRequest = {
  id: string; user: User; path: string; contentType: string; body: Uint8Array;
};
export type AgentReply = { id: string; status: number; body: string };
type Stop = { id: string; stop: string };

const role = process.argv[2];
const startedAt = Date.now();

function connectAgentProcess() {
  const socket = createConnection(agentPipe());
  const send = (reply: AgentReply) => {
    if (socket.writable) socket.write(JSON.stringify(reply) + '\n');
  };
  const { handle, shutdown } = runAgentProcess(send);
  let connected = false;
  socket.on('connect', () => socket.write(JSON.stringify({ role, pid: process.pid }) + '\n'));
  socket.on('error', error => {
    if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) console.error(error.message);
    socket.destroy();
  });
  socket.once('close', async () => {
    if (connected) console.info('[' + role + '] API 已断开，等待重新连接');
    await shutdown();
    setTimeout(connectAgentProcess, 1000);
  });
  createInterface({ input: socket }).on('error', () => socket.destroy()).on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.ready) {
        connected = true;
        console.info('[' + role + '] API 已连接，pid=' + process.pid);
        return;
      }
      if (!connected) return socket.destroy();
      if ('body' in message) message.body = Buffer.from(message.body, 'base64');
      void handle(message).catch(() => socket.destroy());
    } catch { socket.destroy(); }
  });
}

// Each role owns one process. A user's tools and network connections live in
// their own thread so even a non-cooperative tool can be stopped independently.
function runAgentProcess(send: (reply: AgentReply) => void) {
  const users = new Map<string, { worker: Worker; pending: Set<string>; idle?: NodeJS.Timeout }>();
  const handle = async (message: AgentRequest | Stop) => {
    if ('stop' in message) {
      const current = users.get(message.stop);
      if (current) {
        users.delete(message.stop);
        clearTimeout(current.idle);
        await current.worker.terminate();
      }
      send({ id: message.id, status: 200, body: '{}' });
      return;
    }
    const { user } = message;
    const allowed = role === 'background' ? ['/api/v1/cruise/trigger']
      : ['/api/v1/sessions/messages', '/api/v1/resumes/upload', '/api/v1/resumes/compare'];
    if (!allowed.includes(message.path)) {
      send({ id: message.id, status: 400, body: '{}' });
      return;
    }
    let current = users.get(user.id);
    if (!current) {
      const worker = new Worker(
        "const { url } = require('node:worker_threads').workerData; " +
        "import('tsx/esm/api').then(({ tsImport }) => tsImport(url, url))",
        { eval: true, execArgv: [], workerData: { user, startedAt, url: import.meta.url } },
      );
      const pending = new Set<string>();
      const entry: { worker: Worker; pending: Set<string>; idle?: NodeJS.Timeout } = { worker, pending };
      users.set(user.id, entry);
      current = entry;
      worker.on('message', (reply: AgentReply) => {
        if (!pending.delete(reply.id)) return;
        send(reply);
        if (!pending.size && users.get(user.id) === entry) {
          entry.idle = setTimeout(() => {
            users.delete(user.id);
            void worker.terminate();
          }, 120_000);
        }
      });
      worker.on('error', error => console.error('[Agent]', role, error));
      worker.once('exit', () => {
        const stopped = users.get(user.id) !== entry;
        if (!stopped) users.delete(user.id);
        clearTimeout(entry.idle);
        for (const id of pending) send({ id, status: stopped ? 401 : 503, body: '' });
      });
    }
    clearTimeout(current.idle);
    current.pending.add(message.id);
    console.info('[' + role + '] 开始处理', message.path);
    current.worker.postMessage(message);
  };
  const shutdown = async () => {
    const active = [...users.values()];
    users.clear();
    await Promise.all(active.map(entry => {
      clearTimeout(entry.idle);
      return entry.worker.terminate();
    }));
  };
  return { handle, shutdown };
}

if (isMainThread) {
  if (!['main', 'background'].includes(role)) throw new Error('INVALID_AGENT_ROLE');
  if (process.send) {
    const { handle } = runAgentProcess(reply => process.send?.(reply));
    process.once('disconnect', () => process.exit(0));
    process.on('message', handle);
    process.send({ ready: true, role, pid: process.pid });
  } else {
    console.info('[' + role + '] 等待 API 连接');
    connectAgentProcess();
  }
} else {
  const store = new SqliteStore(process.env.PAOCHI_DB_PATH);
  const user: User = workerData.user;
  const app = createServerApp({
    store, agentUser: user, startedAt: workerData.startedAt, env: process.env,
    logger: createServerLogger({ logFilePath: resolve('logs/server.log') }),
    enableLiveSearch: true, cruiseCooldownMs: 24 * 60 * 60 * 1000,
  });
  parentPort!.on('message', async (request: AgentRequest) => {
    const { id, path, contentType, body } = request;
    if (request.user.id !== user.id || !store.hasActiveSession(user.id)) {
      parentPort!.postMessage({ id, status: 401, body: '' });
      return;
    }
    try {
      const response = await app.request(path, {
        method: 'POST', headers: { 'content-type': contentType }, body: Buffer.from(body),
      });
      parentPort!.postMessage({ id, status: response.status, body: await response.text() });
    } catch (error) {
      console.error('[Agent]', error);
      parentPort!.postMessage({ id, status: 503, body: '' });
    }
  });
}
