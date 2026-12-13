import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

describe('Loop 2: Search, Recommend, Pagination, Quiet Mode, and Dislike Rewrite', () => {
  const tempDirs: string[] = [];
  const stores: SqliteStore[] = [];

  afterEach(() => {
    while (stores.length > 0) stores.pop()?.close();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  const registerAndGetCookie = async (
    app: ReturnType<typeof createServerApp>,
    username: string,
    password: string,
  ) => {
    const res = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  it('isolates jobs per user while sharing companies cursor, and limits .env model fallback to admin/test only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-loop2-iso-'));
    tempDirs.push(dir);
    const store = new SqliteStore(join(dir, 'loop2.sqlite'));
    stores.push(store);

    const app = createServerApp({
      store,
      env: {
        MODEL_API_KEY: 'sk-env-shared',
        MODEL_NAME: 'deepseek-v4-flash',
        MODEL_BASE_URL: 'https://ark.cn-beijing.volces.com/api/coding/v3',
        MODEL_PROTOCOL: 'Response',
      },
    });

    const cookieAdmin = await registerAndGetCookie(app, 'admin', 'admin123');
    const cookieTest = await registerAndGetCookie(app, 'test', 'test123');
    const cookieAlice = await registerAndGetCookie(app, 'alice', 'alice123');

    const hAdmin = ((await (await app.request('/api/v1/system/health', { headers: { cookie: cookieAdmin } })).json()) as {
      data: { modelConfigured: boolean };
    }).data;
    const hTest = ((await (await app.request('/api/v1/system/health', { headers: { cookie: cookieTest } })).json()) as {
      data: { modelConfigured: boolean };
    }).data;
    const hAlice = ((await (await app.request('/api/v1/system/health', { headers: { cookie: cookieAlice } })).json()) as {
      data: { modelConfigured: boolean };
    }).data;

    expect(hAdmin.modelConfigured).toBe(true);
    expect(hTest.modelConfigured).toBe(true);
    expect(hAlice.modelConfigured).toBe(false);

    // Import job as admin -> isolated from alice
    const imp = await app.request('/api/v1/jobs/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieAdmin },
      body: JSON.stringify({
        title: 'AI Agent 前端工程师',
        company: '星云智算',
        text: 'React 19 WebSocket SQLite 工作台',
        salary: '40K',
      }),
    });
    expect(imp.status).toBe(200);

    const adminJobs = ((await (await app.request('/api/v1/jobs?limit=20&offset=0', { headers: { cookie: cookieAdmin } })).json()) as {
      data: { items: unknown[]; total: number };
    }).data;
    const aliceJobs = ((await (await app.request('/api/v1/jobs?limit=20&offset=0', { headers: { cookie: cookieAlice } })).json()) as {
      data: { items: unknown[]; total: number };
    }).data;

    expect(adminJobs.total).toBe(1);
    expect(aliceJobs.total).toBe(0);

    // Shared companies cursor check
    const companies = await store.listCompanies(5);
    expect(companies.length).toBeGreaterThan(0);
    await store.markCompanySearched(companies[0]!.id);
    const updated = await store.getCompanyById(companies[0]!.id);
    expect(updated?.lastSearchedAt).toBeDefined();
  });

  it('persists quietModeEnabled (default false) and cruise settings in SQLite', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);
    const app = createServerApp({ store });
    const cookie = await registerAndGetCookie(app, 'test', 'test123');

    const getRes1 = await app.request('/api/v1/cruise/settings', { headers: { cookie } });
    const s1 = ((await getRes1.json()) as {
      data: { quietModeEnabled: boolean; quietStart: number; quietEnd: number; enabled: boolean };
    }).data;
    expect(s1.quietModeEnabled).toBe(false);
    expect(s1.quietStart).toBe(23);
    expect(s1.quietEnd).toBe(7);
    expect(s1.enabled).toBe(true);

    const updRes = await app.request('/api/v1/cruise/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ quietModeEnabled: true, scheduledSearch: false }),
    });
    expect(updRes.status).toBe(200);
    const s2 = ((await updRes.json()) as {
      data: { quietModeEnabled: boolean; scheduledSearch: boolean };
    }).data;
    expect(s2.quietModeEnabled).toBe(true);
    expect(s2.scheduledSearch).toBe(false);
  });

  it('supports combined status + keyword pagination (20/page) on /api/v1/jobs', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);
    const app = createServerApp({ store });
    const cookie = await registerAndGetCookie(app, 'test', 'test123');

    for (let i = 1; i <= 25; i += 1) {
      await app.request('/api/v1/jobs/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify({
          title: `高级前端工程师 #${i}`,
          company: `公司${i}`,
          text: i % 2 === 0 ? 'React WebSocket 全栈' : 'Vue 静态页',
          salary: '35K',
        }),
      });
    }

    const page1 = ((await (await app.request('/api/v1/jobs?status=ALL&limit=20&offset=0', { headers: { cookie } })).json()) as {
      data: { items: unknown[]; total: number; openCount: number; closedCount: number };
    }).data;
    expect(page1.total).toBe(25);
    expect(page1.items).toHaveLength(20);
    expect(page1.openCount).toBe(25);

    const page2 = ((await (await app.request('/api/v1/jobs?status=ALL&limit=20&offset=20', { headers: { cookie } })).json()) as {
      data: { items: unknown[]; total: number };
    }).data;
    expect(page2.items).toHaveLength(5);

    const kwRes = ((await (await app.request('/api/v1/jobs?status=OPEN&keyword=WebSocket&limit=20&offset=0', { headers: { cookie } })).json()) as {
      data: { items: unknown[]; total: number };
    }).data;
    expect(kwRes.total).toBe(12);
  });

  it('enforces >= RECOMMEND_MIN_SCORE (75) and max 1 push per cruise, and rewrites Preference after NEGATIVE_REWRITE_THRESHOLD dislikes', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);
    const app = createServerApp({
      store,
      env: {
        RECOMMEND_MIN_SCORE: '75',
        NEGATIVE_REWRITE_THRESHOLD: '3',
        CRUISE_MAX_COMPANIES: '10',
      },
    });
    const cookie = await registerAndGetCookie(app, 'test', 'test123');

    await app.request('/api/v1/preference/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ promptText: '期望上海 React 岗位' }),
    });
    await app.request('/api/v1/resume/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ content: '6年 React TypeScript 架构经验' }),
    });

    // Import 3 jobs: 2 high match, 1 low match (<75)
    for (const item of [
      { title: 'AI 工作台前端专家', company: '星云智算', text: 'React TypeScript 上海工作台', salary: '45K' },
      { title: 'React 资深架构师', company: '清风数科', text: 'React TypeScript 上海前端', salary: '42K' },
      { title: 'Java 运维专员', company: '某传统公司', text: 'Linux 机房运维', salary: '12K' },
    ]) {
      await app.request('/api/v1/jobs/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify(item),
      });
    }

    // Trigger cold-start / manual cruise -> pushes at most 1 recommendation >= 75
    const cruiseRes = await app.request('/api/v1/cruise/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ reason: 'COLD_START' }),
    });
    expect(cruiseRes.status).toBe(200);
    const cruiseData = ((await cruiseRes.json()) as {
      data: { pushedCount: number; skippedCompanies: number };
    }).data;
    expect(cruiseData.pushedCount).toBe(1);

    const recs1 = ((await (await app.request('/api/v1/recommendations', { headers: { cookie } })).json()) as {
      data: Array<{ id: string; jobId: string; score: number }>;
    }).data;
    expect(recs1).toHaveLength(1);
    expect(recs1[0]!.score).toBeGreaterThanOrEqual(75);

    // Trigger 2nd cruise to push the 2nd >=75 job
    await app.request('/api/v1/cruise/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ reason: 'MANUAL' }),
    });
    const recs2 = ((await (await app.request('/api/v1/recommendations', { headers: { cookie } })).json()) as {
      data: Array<{ id: string; jobId: string; score: number }>;
    }).data;
    expect(recs2).toHaveLength(2);

    // Dislike 3 times (reaching NEGATIVE_REWRITE_THRESHOLD=3) -> triggers Preference rewrite!
    const allJobs = ((await (await app.request('/api/v1/jobs?limit=20&offset=0', { headers: { cookie } })).json()) as {
      data: { items: Array<{ id: string }> };
    }).data.items;

    for (const [idx, job] of allJobs.slice(0, 3).entries()) {
      const dislikeRes = await app.request('/api/v1/recommendations/dislike', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify({
          jobIds: [job.id],
          reason: idx === 0 ? '薪资低' : idx === 1 ? '外包' : '方向不符',
        }),
      });
      expect(dislikeRes.status).toBe(200);
    }

    const prefAfter = ((await (await app.request('/api/v1/preference', { headers: { cookie } })).json()) as {
      data: { promptText: string; version: number };
    }).data;
    expect(prefAfter.version).toBeGreaterThan(1);
    expect(prefAfter.promptText).toMatch(/薪资低|外包|方向不符/);
  });
});
