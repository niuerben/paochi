import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PaochiClient } from '@paochi/sdk';
import { Context } from '../../packages/agent/src/context.js';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

describe('Loop 1: Boundaries & Restart Persistence', () => {
  const tempDirs: string[] = [];
  const stores: SqliteStore[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('returns clear model-configuration guidance when no model is configured', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const app = createServerApp({ store, model: null });
    const client = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app.request(String(input).replace('http://localhost', ''), init),
    });

    const health = await client.getHealth();
    expect(health.modelConfigured).toBe(false);

    const task = await client.sendMessage({ text: '你好' });
    expect(task.status).toBe('QUEUED');

    const state = await client.getState();
    expect(state.messages.some((m) => m.role === 'assistant' && m.text.includes('尚未配置 AI 模型'))).toBe(true);
  });

  it('compacts oversized resume, preference, and history within 26,000 chars', () => {
    const now = '2026-12-10T10:00:00Z';
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const subject = { kind: 'conversation' as const, id: sessionId, version: 1 };

    const longMessages = Array.from({ length: 20 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      version: 1,
      createdAt: now,
      updatedAt: now,
      sessionId,
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `历史消息 ${i + 1}: ` + 'x'.repeat(1800),
    }));

    const ctx = new Context({
      task: {
        id: '22222222-2222-4222-8222-222222222222',
        version: 1,
        createdAt: now,
        updatedAt: now,
        sessionId,
        type: 'MAIN',
        subject,
        reason: 'USER_MESSAGE',
        payload: {},
        dedupeKey: 'compact-test',
        status: 'RUNNING',
        generation: 1,
        attempts: 1,
      },
      preference: {
        id: '33333333-3333-4333-8333-333333333333',
        version: 1,
        createdAt: now,
        updatedAt: now,
        promptText: '偏好要求：' + 'p'.repeat(9500),
      },
      resume: {
        id: '44444444-4444-4444-8444-444444444444',
        version: 1,
        createdAt: now,
        updatedAt: now,
        content: '个人经历：' + 'r'.repeat(14500),
        isActive: true,
      },
      session: {
        id: sessionId,
        version: 1,
        createdAt: now,
        updatedAt: now,
        subject,
        title: '主对话',
        summary: '',
        summaryThrough: 0,
      },
      messages: longMessages,
    });

    const compacted = ctx.compactContext();
    const totalChars = compacted.reduce((sum, m) => sum + m.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(26000);
  });

  it('rejects empty messages and invalid sync cursors with 400 error envelopes', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);
    const app = createServerApp({ store });

    const badMsgRes = await app.request('/api/v1/sessions/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    expect(badMsgRes.status).toBe(400);
    const badMsgJson = (await badMsgRes.json()) as { ok: boolean; error: { code: string } };
    expect(badMsgJson.ok).toBe(false);
    expect(badMsgJson.error.code).toBe('INVALID_INPUT');

    const badSyncRes = await app.request('/api/v1/sync?after=-5');
    expect(badSyncRes.status).toBe(400);
    const badSyncJson = (await badSyncRes.json()) as { ok: boolean; error: { code: string } };
    expect(badSyncJson.ok).toBe(false);
    expect(badSyncJson.error.code).toBe('INVALID_CURSOR');
  });

  it('persists and recovers all Loop 1 entities across file-backed SQLite restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-loop1-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'app.sqlite');

    const mockModel = {
      configured: true,
      async callModel() {
        return { text: '收到，已记录你的求职目标。', tool_calls: [] };
      },
    };

    const store1 = new SqliteStore(dbPath);
    const app1 = createServerApp({ store: store1, model: mockModel as never });
    const client1 = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app1.request(String(input).replace('http://localhost', ''), init),
    });

    await client1.updateResume({ content: '8年全栈工程师，精通 React / Node.js' });
    await client1.updatePreference({ promptText: '上海 35k+，双休' });
    await client1.sendMessage({ text: '帮我评估一下当前竞争力' });
    const eventsBefore = await client1.listSyncEvents(0);
    const lastCursor = eventsBefore[eventsBefore.length - 1]?.cursor ?? 0;
    expect(lastCursor).toBeGreaterThanOrEqual(4);
    store1.close();

    const store2 = new SqliteStore(dbPath);
    stores.push(store2);
    const app2 = createServerApp({ store: store2, model: mockModel as never });
    const client2 = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app2.request(String(input).replace('http://localhost', ''), init),
    });

    const recoveredState = await client2.getState();
    expect(recoveredState.resume.content).toContain('8年全栈工程师');
    expect(recoveredState.preference.promptText).toBe('上海 35k+，双休');
    expect(recoveredState.sessions.length).toBe(1);
    expect(recoveredState.messages.length).toBe(2);
    expect(recoveredState.messages[1]?.text).toContain('已记录你的求职目标');

    await client2.updatePreference({ promptText: '上海 38k+，双休' });
    const incrementalEvents = await client2.listSyncEvents(lastCursor);
    expect(incrementalEvents).toHaveLength(1);
    expect(incrementalEvents[0]?.cursor).toBe(lastCursor + 1);
    expect(incrementalEvents[0]?.entityKind).toBe('preference');
  });

  it('persists model configuration across server restarts without re-entering API key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-model-persist-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'app.sqlite');

    // Boot 1: save model via HTTP API
    const store1 = new SqliteStore(dbPath);
    const app1 = createServerApp({ store: store1 });
    const client1 = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app1.request(String(input).replace('http://localhost', ''), init),
    });

    expect((await client1.getHealth()).modelConfigured).toBe(false);
    await client1.configureModel({
      key: 'sk-persisted-key',
      model: 'deepseek-v4-flash',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
      protocol: 'Response',
    });
    expect((await client1.getHealth()).modelConfigured).toBe(true);
    store1.close();

    // Boot 2: fresh server instance on same DB file without passing model
    const store2 = new SqliteStore(dbPath);
    stores.push(store2);
    const app2 = createServerApp({ store: store2 });
    const client2 = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app2.request(String(input).replace('http://localhost', ''), init),
    });

    const health2 = await client2.getHealth();
    expect(health2.modelConfigured).toBe(true);
    const state2 = await client2.getState();
    expect(state2.modelConfigured).toBe(true);
  });

  it('auto-configures model from environment variables on clean boot', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const app = createServerApp({
      store,
      env: {
        MODEL_API_KEY: 'sk-env-key',
        MODEL_NAME: 'deepseek-v4-flash',
        MODEL_BASE_URL: 'https://ark.cn-beijing.volces.com/api/coding/v3',
        MODEL_PROTOCOL: 'Response',
      },
    });
    let cookie = '';
    const client = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (cookie) headers.set('cookie', cookie);
        const res = await app.request(String(input).replace('http://localhost', ''), {
          ...init,
          headers,
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0] ?? cookie;
        return res;
      },
    });

    await client.register({ username: 'test', password: 'password123' });
    const health = await client.getHealth();
    expect(health.modelConfigured).toBe(true);
  });
});
