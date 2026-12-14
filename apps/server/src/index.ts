import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { startAgentProcesses } from './scheduler-process.js';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { createServerApp } from './http/app.js';
import { createServerLogger } from './logger.js';

const envPath = resolve('.env');
if (existsSync(envPath)) {
  const content = readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const port = Number(process.env.PAOCHI_PORT ?? 3210);
const dbPath = process.env.PAOCHI_DB_PATH ?? 'data/app.sqlite';
const store = new SqliteStore(dbPath);

const logger = createServerLogger({ logFilePath: resolve('logs/server.log') });
const apiOnly = process.argv.includes('--api-only');
const agents = await startAgentProcesses(store, apiOnly);
const app = createServerApp({ store, env: process.env, logger, agents });

const runScheduledCruiseForActiveUsers = async () => {
  await Promise.all(store.listUsers().map(async user => {
    if (!store.hasActiveSession(user.id)) return;
    const settings = await store.getCruiseSettings(user.id);
    if (!settings.enabled || !settings.scheduledSearch) return;
    await agents.dispatchAgentRequest({
      user, path: '/api/v1/cruise/trigger', contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ reason: 'SCHEDULED' })),
    });
  })).catch(error => console.error('[paochi-server] scheduled cruise error', error));
};

const server = serve({ fetch: app.fetch, port }, info => {
  console.info('[API] listening on http://127.0.0.1:' + info.port,
    apiOnly ? 'pid=' + process.pid + ' · 独立模式' : JSON.stringify({ api: process.pid, main: agents.pids[0], background: agents.pids[1] }));
});
setTimeout(runScheduledCruiseForActiveUsers, 3000);
setInterval(runScheduledCruiseForActiveUsers, 60_000);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  server.close();
  agents.close();
  store.close();
  process.exit(0);
});
