import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CompanyDirectory, CompanyStorePort } from '@paochi/contracts';
import { SqliteStore, SqliteRuntimeStore } from '../src/store.js';

describe('SqliteStore CompanyDirectory (AC-INFRA-08)', () => {
  let directory: string;
  let path: string;
  let store: SqliteStore & CompanyStorePort;
  let sql: DatabaseSync;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-company-'));
    path = join(directory, 'app.sqlite');
    // SqliteStore is the unified facade
    store = new SqliteStore(path) as unknown as (SqliteStore & CompanyStorePort);
    sql = new DatabaseSync(path);
  });

  afterEach(() => {
    sql?.close();
    store?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('initializes companies table and indexes without errors', () => {
    const tableInfo = sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='companies'").get() as { name?: string };
    expect(tableInfo?.name).toBe('companies');

    const indexInfo = sql.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_companies_name'").get() as { name?: string };
    expect(indexInfo?.name).toBe('idx_companies_name');
  });

  it('auto-seeds default tech company whitelist on initial startup', async () => {
    // Should have pre-seeded companies (Tencent, Alibaba, ByteDance, etc.)
    const alibaba = await store.lookupCompany('阿里巴巴');
    expect(alibaba).toBeDefined();
    expect(alibaba?.name).toBe('阿里巴巴');
    expect(alibaba?.status).toBe('VERIFIED');
    expect(alibaba?.campusUrl).toContain('alibaba.com');

    const tencent = await store.lookupCompany('腾讯');
    expect(tencent).toBeDefined();
    expect(tencent?.campusUrl).toContain('qq.com');
  });

  it('recalls company by name or alias accurately', async () => {
    // Alias lookup for Alibaba
    const ali = await store.lookupCompany('阿里');
    expect(ali).toBeDefined();
    expect(ali?.name).toBe('阿里巴巴');

    // Alias lookup for ByteDance
    const byte = await store.lookupCompany('字节');
    expect(byte).toBeDefined();
    expect(byte?.name).toMatch(/字节跳动|字节/);

    // Unregistered company returns undefined
    const unknown = await store.lookupCompany('未知的火星科技公司');
    expect(unknown).toBeUndefined();
  });

  it('supports dynamic registration and alias merging for unknown companies', async () => {
    const created = await store.registerCompany({
      name: '月之暗面',
      aliases: ['Moonshot', 'Kimi'],
      campusUrl: 'https://talent.moonshot.cn',
      socialUrl: 'https://www.moonshot.cn/careers',
      status: 'VERIFIED',
    });

    expect(created.id).toBeDefined();
    expect(created.name).toBe('月之暗面');

    // Lookup by alias Moonshot
    const foundByMoonshot = await store.lookupCompany('Moonshot');
    expect(foundByMoonshot?.id).toBe(created.id);

    // Lookup by alias Kimi
    const foundByKimi = await store.lookupCompany('Kimi');
    expect(foundByKimi?.id).toBe(created.id);

    // Idempotent update: register again with new alias 'DarkSide'
    const updated = await store.registerCompany({
      name: '月之暗面',
      aliases: ['DarkSide', 'Kimi'],
      socialUrl: 'https://careers.moonshot.cn',
    });

    expect(updated.id).toBe(created.id);
    expect(updated.aliases).toContain('Moonshot');
    expect(updated.aliases).toContain('DarkSide');
    expect(updated.aliases).toContain('Kimi');

    const foundByNewAlias = await store.lookupCompany('DarkSide');
    expect(foundByNewAlias?.id).toBe(created.id);
  });

  it('protects companies table from runtime pipeline resets', async () => {
    await store.registerCompany({
      name: '深度求索',
      aliases: ['DeepSeek'],
      campusUrl: 'https://www.deepseek.com/campus',
      status: 'VERIFIED',
    });

    // Resetting runtime tables should not touch companies table
    if (typeof (store as any).cleanRuntimeRecords === 'function') {
      await (store as any).cleanRuntimeRecords();
    }

    const deepseek = await store.lookupCompany('DeepSeek');
    expect(deepseek).toBeDefined();
    expect(deepseek?.name).toBe('深度求索');
  });

  it('lists companies with pagination limit', async () => {
    const list = await store.listCompanies(10);
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThanOrEqual(10);
  });
});
