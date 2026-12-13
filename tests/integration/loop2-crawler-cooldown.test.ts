import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

async function registerCookie(app: ReturnType<typeof createServerApp>, username: string, password: string) {
  const res = await app.request('/api/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  expect(res.status).toBe(200);
  return cookie;
}

describe('Loop 2: Heterogeneous Crawling, Cooldown Resume, Restart Recovery, and Load/Risk Skipping', () => {
  const stores: SqliteStore[] = [];
  const servers: Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (stores.length > 0) {
      try {
        stores.pop()?.close();
      } catch {
        // Ignore already closed stores
      }
    }
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await new Promise<void>((r) => s.close(() => r()));
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  it('Scheme 1: crawls heterogeneous local A/B/C career sites, skips during cooldown, and resumes after cooldown expires', async () => {
    // 1. Start local HTTP server hosting 3 heterogeneous career endpoints
    const siteServer = createServer((req, res) => {
      if (req.url === '/site-a') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jobs: [
              { title: 'AI 前端架构师', salary: '35-50K', location: '上海', text: 'React 19 TypeScript 工作台' },
            ],
          }),
        );
      } else if (req.url === '/site-b') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<div class="jd"><h2>资深全栈工程师</h2><p>Node.js SQLite</p></div>');
      } else {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('极端格式测试岗位|无薪资无城市|超长连续文本' + 'A'.repeat(240));
      }
    });
    await new Promise<void>((r) => siteServer.listen(0, '127.0.0.1', () => r()));
    servers.push(siteServer);
    const port = (siteServer.address() as { port: number }).port;

    const store = new SqliteStore(':memory:');
    stores.push(store);
    // Clear seeded companies and register 3 heterogeneous local sites
    (store as any).db.exec('DELETE FROM companies');
    await store.registerCompany({ name: '异构站A', campusUrl: `http://127.0.0.1:${port}/site-a` });
    await store.registerCompany({ name: '异构站B', campusUrl: `http://127.0.0.1:${port}/site-b` });
    await store.registerCompany({ name: '异构站C', campusUrl: `http://127.0.0.1:${port}/site-c` });

    let nowMs = 1_700_000_000_000;
    const crawledOrder: string[] = [];

    const app = createServerApp({
      store,
      model: null,
      cruiseCooldownMs: 60_000,
      nowProvider: () => nowMs,
      env: { CRUISE_MAX_COMPANIES: '1', RECOMMEND_MIN_SCORE: '75' },
      cruiseCrawler: async ({ company }) => {
        crawledOrder.push(company.name);
        const resp = await fetch(company.campusUrl!);
        const body = await resp.text();
        if (company.name === '异构站A') {
          const parsed = JSON.parse(body) as { jobs: Array<{ title: string; salary: string; location: string; text: string }> };
          return parsed.jobs.map((j) => ({
            company: company.name,
            title: j.title,
            text: j.text,
            locations: [j.location],
            salary: { status: 'known' as const, value: j.salary },
            urls: [company.campusUrl!],
            categories: ['JSON站'],
            status: 'OPEN' as const,
          }));
        }
        if (company.name === '异构站B') {
          return [
            {
              company: company.name,
              title: '资深全栈工程师',
              text: body,
              locations: [],
              salary: { status: 'unknown' as const },
              urls: [company.campusUrl!],
              categories: ['HTML站'],
              status: 'OPEN' as const,
            },
          ];
        }
        return [
          {
            company: company.name,
            title: '极端格式岗位',
            text: body,
            locations: [],
            salary: { status: 'unknown' as const },
            urls: [],
            categories: [],
            status: 'OPEN' as const,
          },
        ];
      },
    });

    const cookie = await registerCookie(app, 'scheme1_user', 'pass123');

    // Round 1 -> crawls A
    await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    expect(crawledOrder).toEqual(['异构站A']);

    // Advance 10s (within 60s cooldown): A is still in cooldown -> picks B, then C
    nowMs += 10_000;
    await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    nowMs += 10_000;
    await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    expect(crawledOrder).toEqual(['异构站A', '异构站B', '异构站C']);

    // Within cooldown for all 3 (only 20s passed since A): next trigger crawls 0 companies
    nowMs += 5_000;
    await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    expect(crawledOrder).toHaveLength(3);

    // Advance past 60s cooldown -> automatically resumes with oldest company A
    nowMs += 40_000;
    await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    expect(crawledOrder).toEqual(['异构站A', '异构站B', '异构站C', '异构站A']);

    // Verify jobs landed in user's job library
    const jobsRes = await app.request('/api/v1/jobs?limit=20&offset=0', { headers: { cookie } });
    const jobsData = ((await jobsRes.json()) as { data: { items: Array<{ company: string }>; total: number } }).data;
    expect(jobsData.total).toBeGreaterThanOrEqual(3);
    const companiesInLibrary = new Set(jobsData.items.map((j) => j.company));
    expect(companiesInLibrary.has('异构站A')).toBe(true);
    expect(companiesInLibrary.has('异构站B')).toBe(true);
    expect(companiesInLibrary.has('异构站C')).toBe(true);
  });

  it('Scheme 3: persists cursor across server & store restart and resumes from company B after cooldown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-loop2-restart-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'app.sqlite');

    let nowMs = 1_700_000_000_000;
    const store1 = new SqliteStore(dbPath);
    stores.push(store1);
    (store1 as any).db.exec('DELETE FROM companies');
    await store1.registerCompany({ name: '重启前公司A', campusUrl: 'https://a.example.com' });
    await store1.registerCompany({ name: '重启后公司B', campusUrl: 'https://b.example.com' });

    const app1 = createServerApp({
      store: store1,
      model: null,
      cruiseCooldownMs: 30_000,
      nowProvider: () => nowMs,
      env: { CRUISE_MAX_COMPANIES: '1' },
      cruiseCrawler: async ({ company }) => [
        {
          company: company.name,
          title: `${company.name} 研发岗`,
          text: `${company.name} 岗位描述`,
          locations: ['上海'],
          salary: { status: 'known' as const, value: '30K' },
          urls: [],
          categories: ['React'],
          status: 'OPEN' as const,
          contentHash: `stable:${company.name}`,
        },
      ],
    });

    const cookie = await registerCookie(app1, 'restart_u', 'pass123');
    await app1.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    store1.close();

    // Reopen SQLite & create new server instance after cooldown expires
    nowMs += 45_000;
    const store2 = new SqliteStore(dbPath);
    stores.push(store2);
    const resumedCompanies: string[] = [];

    const app2 = createServerApp({
      store: store2,
      model: null,
      cruiseCooldownMs: 30_000,
      nowProvider: () => nowMs,
      env: { CRUISE_MAX_COMPANIES: '1' },
      cruiseCrawler: async ({ company }) => {
        resumedCompanies.push(company.name);
        return [
          {
            company: company.name,
            title: `${company.name} <script>alert(1)</script> 超长标题岗位`,
            text: '包含 Emoji 🚀 与特殊符号 <>&" 的异构 JD',
            locations: [],
            salary: { status: 'unknown' as const },
            urls: [],
            categories: [],
            status: 'OPEN' as const,
            contentHash: `stable:${company.name}`,
          },
        ];
      },
    });

    // Login again on restarted server
    const loginRes = await app2.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'restart_u', password: 'pass123' }),
    });
    const cookie2 = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    await app2.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie: cookie2 } });
    // Must resume with B (whose last_searched_at is NULL), NOT restart from A
    expect(resumedCompanies).toEqual(['重启后公司B']);

    const jobsRes = await app2.request('/api/v1/jobs?limit=20&offset=0', { headers: { cookie: cookie2 } });
    const jobsData = ((await jobsRes.json()) as { data: { items: Array<{ company: string }>; total: number } }).data;
    expect(jobsData.total).toBe(2);
    expect(jobsData.items.map((j) => j.company).sort()).toEqual(['重启前公司A', '重启后公司B'].sort());
  });

  it('Scheme 4: enforces CRUISE_MAX_COMPANIES=10, skips NEED_TAKEOVER/TIMED_OUT risks, and resumes 11-12 on next round', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);
    (store as any).db.exec('DELETE FROM companies');
    for (let i = 1; i <= 12; i += 1) {
      await store.registerCompany({ name: `企业${String(i).padStart(2, '0')}`, campusUrl: `https://c${i}.example.com` });
    }

    let nowMs = 1_700_000_000_000;
    const scanned: string[] = [];

    const app = createServerApp({
      store,
      model: null,
      cruiseCooldownMs: 60_000,
      nowProvider: () => nowMs,
      env: { CRUISE_MAX_COMPANIES: '10' },
      cruiseCrawler: async ({ company }) => {
        scanned.push(company.name);
        if (company.name === '企业03') throw new Error('NEED_TAKEOVER');
        if (company.name === '企业07') throw new Error('TIMED_OUT');
        return [
          {
            company: company.name,
            title: `${company.name} 前端开发`,
            text: `${company.name} JD 正文`,
            locations: ['上海'],
            salary: { status: 'known' as const, value: '28K' },
            urls: [],
            categories: ['React'],
            status: 'OPEN' as const,
          },
          {
            company: company.name,
            title: `${company.name} 后端开发`,
            text: `${company.name} Node.js`,
            locations: ['北京'],
            salary: { status: 'known' as const, value: '30K' },
            urls: [],
            categories: ['Node.js'],
            status: 'OPEN' as const,
          },
        ];
      },
    });

    const cookie = await registerCookie(app, 'load_user', 'pass123');

    // Round 1: scans 10 companies, skips 2 errors, imports 8 * 2 = 16 jobs
    const r1 = await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    const d1 = ((await r1.json()) as { data: { skippedCompanies: string[] } }).data;
    expect(scanned).toHaveLength(10);
    expect(d1.skippedCompanies).toHaveLength(2);
    expect(d1.skippedCompanies.join(' ')).toContain('NEED_TAKEOVER');
    expect(d1.skippedCompanies.join(' ')).toContain('TIMED_OUT');

    // Round 2 (within cooldown for first 10): automatically picks up remaining 11 and 12 (4 more jobs -> total 20 -> wait, add 1 more or verify 20)
    nowMs += 5_000;
    await app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie } });
    expect(scanned).toHaveLength(12);
    expect(scanned.slice(10)).toEqual(['企业11', '企业12']);

    // Verify 20 jobs in library (10 successful companies * 2 jobs each)
    const p1 = ((await (await app.request('/api/v1/jobs?limit=20&offset=0', { headers: { cookie } })).json()) as {
      data: { items: unknown[]; total: number };
    }).data;
    expect(p1.total).toBe(20);
    expect(p1.items).toHaveLength(20);
  });

  it('enforces per-user concurrency lock on POST /api/v1/cruise/trigger so only 1 task runs at a time', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);
    (store as any).db.exec('DELETE FROM companies');
    await store.registerCompany({ name: '锁测试企业', campusUrl: 'https://lock.example.com' });

    let crawlCount = 0;
    const app = createServerApp({
      store,
      model: null,
      env: { CRUISE_MAX_COMPANIES: '1' },
      cruiseCrawler: async () => {
        crawlCount += 1;
        await new Promise((r) => setTimeout(r, 120));
        return [];
      },
    });

    const cookie = await registerCookie(app, 'lock_user', 'pass123');
    const [r1, r2, r3] = await Promise.all([
      app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie }, body: JSON.stringify({ reason: 'COLD_START' }) }),
      app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie }, body: JSON.stringify({ reason: 'COLD_START' }) }),
      app.request('/api/v1/cruise/trigger', { method: 'POST', headers: { cookie }, body: JSON.stringify({ reason: 'COLD_START' }) }),
    ]);

    const bodies = await Promise.all([r1.json(), r2.json(), r3.json()]) as Array<{ data: { locked?: boolean } }>;
    expect(crawlCount).toBe(1);
    expect(bodies.filter((b) => b.data.locked === true)).toHaveLength(2);
  });
});
