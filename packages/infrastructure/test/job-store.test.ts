import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobQuerySchema, type Job, type JobStorePort } from '@paochi/contracts';
import { SqliteStore, SqliteJobStore, SqliteRuntimeStore } from '../src/store.js';

describe('SqliteJobStore Implementation Acceptance (Red-to-Green)', () => {
  let directory: string;
  let dbPath: string;
  let store: JobStorePort & { close?: () => void };

  const fixture = (overrides: Partial<Job> = {}): Job => ({
    id: randomUUID(),
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    title: '物流运营',
    company: '京东',
    platformJobId: '4864',
    detailUrl: 'https://campus.jd.com/#/details?id=4864',
    applyUrl: 'https://campus.jd.com/#/details?id=4864',
    locations: ['广东省-广州市', '北京市', '四川省-成都市'],
    categories: ['采销与物流方向', '物流类', '京东物流'],
    responsibilities: '1. 系统参与京东物流仓储供应链业务...',
    requirements: '1. 统招本科及以上，27届优先...',
    salary: { status: 'known', value: '面议' },
    status: 'OPEN',
    text: '物流运营 JD 完整文本...',
    contentHash: 'hash_' + randomUUID(),
    sourceId: 'manual',
    sourceKey: 'jd_campus',
    ...overrides,
  });

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-jobs-'));
    dbPath = join(directory, 'app.sqlite');
    const StoreClass = SqliteStore ?? SqliteJobStore;
    store = new StoreClass(dbPath);
  });

  afterEach(() => {
    store?.close?.();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('AC-JOB-01: saves and reads job with hash fragment detailUrl', async () => {
    const job = fixture();
    await store.upsertJob(job);

    const saved = await store.getJobById(job.id);
    expect(saved).toBeDefined();
    expect(saved?.detailUrl).toBe('https://campus.jd.com/#/details?id=4864');
    expect(saved?.title).toBe('物流运营');
    expect(saved?.company).toBe('京东');
    expect(saved?.locations).toContain('广东省-广州市');
  });

  it('AC-JOB-02: performs idempotent upsert based on company and platformJobId without duplicate rows', async () => {
    const job1 = fixture({ platformJobId: 'JD_UNIQUE_001', company: '京东', title: '原标题' });
    await store.upsertJob(job1);

    const job2 = fixture({
      id: randomUUID(), // 不同的内部 id，但业务主键相同
      platformJobId: 'JD_UNIQUE_001',
      company: '京东',
      title: '更新后标题',
    });
    await store.upsertJob(job2);

    const recalled = await store.recallJobs(jobQuerySchema.parse({ company: '京东', status: 'ALL' }));
    expect(recalled.filter((j) => j.platformJobId === 'JD_UNIQUE_001')).toHaveLength(1);
    expect(recalled[0].title).toBe('更新后标题');
  });

  it('AC-JOB-03: supports multi-dimensional filtering by company, location, keyword', async () => {
    const bjJob = fixture({ company: '京东', locations: ['北京市'], title: '算法工程师' });
    const gzJob = fixture({ company: '京东', platformJobId: '4865', locations: ['广州市'], title: '物流专家' });
    const aliJob = fixture({ company: '阿里巴巴', locations: ['杭州市'], title: 'Java开发' });

    await store.upsertJob(bjJob);
    await store.upsertJob(gzJob);
    await store.upsertJob(aliJob);

    // 按公司检索
    const jdOnly = await store.recallJobs(jobQuerySchema.parse({ company: '京东' }));
    expect(jdOnly).toHaveLength(2);

    // 按地点检索
    const gzOnly = await store.recallJobs(jobQuerySchema.parse({ location: '广州' }));
    expect(gzOnly).toHaveLength(1);
    expect(gzOnly[0].title).toBe('物流专家');

    // 按关键词检索
    const algoOnly = await store.recallJobs(jobQuerySchema.parse({ keyword: '算法' }));
    expect(algoOnly).toHaveLength(1);
    expect(algoOnly[0].company).toBe('京东');
  });

  it('creates physical tables and the required indexes with compatible aliases', () => {
    expect(SqliteJobStore).toBe(SqliteStore);
    expect(SqliteRuntimeStore).toBe(SqliteStore);
    const sql = new DatabaseSync(dbPath);
    try {
      expect(sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
        .map(row => row.name)).toEqual(['collection_batches', 'companies', 'jobs', 'preferences', 'recommendations', 'resumes', 'runtime_records']);
      const columns = (table: string) => sql.prepare(`PRAGMA index_list('${table}')`).all()
        .map(index => ({ unique: index.unique,
          columns: sql.prepare(`PRAGMA index_info('${index.name}')`).all().map(row => row.name) }));
      expect(columns('jobs')).toEqual(expect.arrayContaining([
        { unique: 1, columns: ['company', 'platform_job_id'] },
        { unique: 1, columns: ['content_hash'] },
        { unique: 0, columns: ['company', 'status', 'updated_at', 'id'] },
      ]));
      expect(columns('runtime_records')).toContainEqual({ unique: 0, columns: ['task_id'] });
      expect(columns('collection_batches')).toContainEqual({ unique: 0, columns: ['task_id', 'company'] });
    } finally { sql.close(); }
  });

  it('preserves identity across business-key updates and restart', async () => {
    const original = fixture({ createdAt: '2026-01-01T00:00:00.000Z' });
    await store.upsertJob(original);
    await store.upsertJob(fixture({ title: '更新', version: 2 }));
    store.close?.();
    store = new SqliteStore(dbPath);
    expect(await store.getJobById(original.id)).toMatchObject({
      id: original.id, createdAt: original.createdAt, title: '更新', version: 2,
    });
    expect(await store.getJobById(randomUUID())).toBeUndefined();
  });

  it('deduplicates missing platform IDs by hash and rolls back conflicting identities', async () => {
    const first = fixture({ platformJobId: undefined });
    const second = fixture({ platformJobId: undefined });
    await store.upsertJob(first);
    await store.upsertJob(second);
    await store.upsertJob({ ...first, id: randomUUID(), title: '按哈希更新' });
    expect(await store.getJobById(first.id)).toMatchObject({ title: '按哈希更新' });
    await expect(store.upsertJob({ ...second, contentHash: first.contentHash })).rejects.toThrow('JOB_IDENTITY_CONFLICT');
    expect(await store.getJobById(second.id)).toEqual(second);
    expect(await store.recallJobs(jobQuerySchema.parse({}))).toHaveLength(2);
  });

  it('combines filters, applies status and stable pagination, and treats search text literally', async () => {
    const first = fixture({ platformJobId: '1', title: '算法 100%', locations: ['广州市'],
      updatedAt: '2026-01-01T00:00:00Z' });
    const second = fixture({ platformJobId: '2', title: '算法专家', locations: ['广州市'],
      updatedAt: '2026-01-01T00:00:00.500Z' });
    const closed = fixture({ platformJobId: '3', title: '算法专家', status: 'CLOSED' });
    await Promise.all([first, second, closed].map(job => store.upsertJob(job)));
    expect((await store.recallJobs(jobQuerySchema.parse({ company: '京东', location: '广州', keyword: '算法' })))
      .map(job => job.id)).toEqual([second.id, first.id]);
    expect((await store.recallJobs(jobQuerySchema.parse({ limit: 1, offset: 1 }))).map(job => job.id)).toEqual([first.id]);
    expect((await store.recallJobs(jobQuerySchema.parse({ status: 'CLOSED' }))).map(job => job.id)).toEqual([closed.id]);
    expect(await store.recallJobs(jobQuerySchema.parse({ status: 'ALL' }))).toHaveLength(3);
    expect((await store.recallJobs(jobQuerySchema.parse({ keyword: '%' }))).map(job => job.id)).toEqual([first.id]);
    expect(await store.recallJobs(jobQuerySchema.parse({ keyword: "' OR 1=1 --" }))).toEqual([]);
    expect(await store.recallJobs(jobQuerySchema.parse({ id: closed.id }))).toEqual([]);
  });
});
