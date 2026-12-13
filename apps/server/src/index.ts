import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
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
const app = createServerApp({
  store,
  env: process.env,
  logger,
  enableLiveSearch: true,
  cruiseCooldownMs: 24 * 60 * 60 * 1000,
});

const runScheduledCruiseForActiveUsers = async () => {
  try {
    const users = store.listUsers();
    for (const u of users) {
      const settings = await store.getCruiseSettings(u.id);
      if (!settings.enabled || !settings.scheduledSearch) continue;
      const session = store.createUserSession(u.id);
      try {
        await app.request('/api/v1/cruise/trigger', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: `paochi_session=${encodeURIComponent(session.token)}`,
          },
          body: JSON.stringify({ reason: 'SCHEDULED' }),
        });
      } finally {
        store.deleteUserSession(session.token);
      }
    }
  } catch (err) {
    console.error('[paochi-server] scheduled cruise error:', err);
  }
};

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`[paochi-server] listening on http://127.0.0.1:${info.port}`);
  setTimeout(() => {
    void runScheduledCruiseForActiveUsers();
  }, 3000);
  setInterval(() => {
    void runScheduledCruiseForActiveUsers();
  }, 60 * 1000);
});
