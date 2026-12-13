import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

describe('Auth: Multi-user Data Isolation', () => {
  const tempDirs: string[] = [];
  const stores: SqliteStore[] = [];

  afterEach(() => {
    while (stores.length > 0) stores.pop()?.close();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it('strictly isolates preference, resume, model config, messages, and sync events across users and guest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-isolation-'));
    tempDirs.push(dir);
    const store = new SqliteStore(join(dir, 'isolation.sqlite'));
    stores.push(store);

    const mockModel = {
      configured: true,
      async callModel() {
        return { text: '收到，已处理。', tool_calls: [] };
      },
    };

    const app = createServerApp({ store, model: mockModel as never });

    // Register User A
    const regA = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'passwordA1' }),
    });
    const cookieA = (regA.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookieA).toContain('paochi_session=');

    // User A writes resume, preference, and sends a private message
    await app.request('/api/v1/resume/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ content: 'Alice 秘密简历：10年 Rust 架构' }),
    });
    await app.request('/api/v1/preference/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ promptText: 'Alice 期望：只看杭州 50k+' }),
    });
    await app.request('/api/v1/sessions/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ text: 'Alice 的私密对话' }),
    });

    // Register User B
    const regB = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'passwordB2' }),
    });
    const cookieB = (regB.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // User B must see zero data from User A
    const stateBRes = await app.request('/api/v1/system/state', { headers: { cookie: cookieB } });
    const stateB = ((await stateBRes.json()) as {
      data: {
        preference: { promptText: string };
        resume: { content: string };
        messages: Array<{ text: string }>;
        tasks: unknown[];
        jobs: unknown[];
      };
    }).data;
    expect(stateB.preference.promptText).toBe('');
    expect(stateB.resume.content).toBe('');
    expect(stateB.messages).toEqual([]);
    expect(stateB.tasks).toEqual([]);

    const syncBRes = await app.request('/api/v1/sync?after=0', { headers: { cookie: cookieB } });
    const syncB = ((await syncBRes.json()) as { data: unknown[] }).data;
    expect(syncB).toEqual([]);

    // User B writes their own data
    await app.request('/api/v1/preference/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieB },
      body: JSON.stringify({ promptText: 'Bob 期望：上海远程' }),
    });

    // Guest (unauthenticated) must see neither Alice nor Bob
    const stateGuestRes = await app.request('/api/v1/system/state');
    const stateGuest = ((await stateGuestRes.json()) as {
      data: {
        preference: { promptText: string };
        resume: { content: string };
        messages: Array<{ text: string }>;
        tasks: unknown[];
        jobs: unknown[];
      };
    }).data;
    expect(stateGuest.preference.promptText).toBe('');
    expect(stateGuest.resume.content).toBe('');
    expect(stateGuest.messages).toEqual([]);
    expect(stateGuest.tasks).toEqual([]);
    expect(stateGuest.jobs).toEqual([]);

    // User A still sees only Alice's data, untouched by Bob
    const stateARes = await app.request('/api/v1/system/state', { headers: { cookie: cookieA } });
    const stateA = ((await stateARes.json()) as {
      data: {
        preference: { promptText: string };
        resume: { content: string };
        messages: Array<{ text: string }>;
      };
    }).data;
    expect(stateA.preference.promptText).toBe('Alice 期望：只看杭州 50k+');
    expect(stateA.resume.content).toContain('Alice 秘密简历');
    expect(stateA.messages.some((m) => m.text === 'Alice 的私密对话')).toBe(true);
    expect(stateA.messages.some((m) => m.text.includes('Bob'))).toBe(false);
  });

  it('isolates persisted model_configs per user across restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-model-iso-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'iso.sqlite');

    const store1 = new SqliteStore(dbPath);
    const app1 = createServerApp({ store: store1 });

    const regA = await app1.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'passwordA1' }),
    });
    const cookieA = (regA.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const regB = await app1.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'passwordB2' }),
    });
    const cookieB = (regB.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // Only Alice configures a model
    await app1.request('/api/v1/system/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        key: 'sk-alice-secret',
        model: 'gpt-4o-mini',
        baseUrl: 'https://api.openai.com/v1',
        protocol: 'Chat-Completetions',
      }),
    });
    store1.close();

    // Restart server
    const store2 = new SqliteStore(dbPath);
    stores.push(store2);
    const app2 = createServerApp({ store: store2 });

    const healthA = ((await (await app2.request('/api/v1/system/health', { headers: { cookie: cookieA } })).json()) as {
      data: { modelConfigured: boolean };
    }).data;
    const healthB = ((await (await app2.request('/api/v1/system/health', { headers: { cookie: cookieB } })).json()) as {
      data: { modelConfigured: boolean };
    }).data;

    expect(healthA.modelConfigured).toBe(true);
    expect(healthB.modelConfigured).toBe(false);
  });
});
