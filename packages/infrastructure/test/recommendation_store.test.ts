import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Recommendation } from '@paochi/contracts';
import { SqliteRuntimeStore } from '../src/store.js';

const UUID1 = '00000000-0000-4000-8000-000000000001';
const UUID2 = '00000000-0000-4000-8000-000000000002';
const UUID3 = '00000000-0000-4000-8000-000000000003';

describe('SqliteStore: recommendations 表与仓储红灯验收测试', () => {
  let directory: string;
  let path: string;
  let store: SqliteRuntimeStore;
  let sql: DatabaseSync;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-rec-store-'));
    path = join(directory, 'app.sqlite');
    store = new SqliteRuntimeStore(path);
    sql = new DatabaseSync(path);
  });

  afterEach(() => {
    sql?.close();
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('数据库初始化必须自动创建 recommendations 物理表与索引', () => {
    const table = sql.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'recommendations'",
    ).get();
    expect(table).toMatchObject({ name: 'recommendations' });

    const index = sql.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_recommendations_query'",
    ).get();
    expect(index).toMatchObject({ name: 'idx_recommendations_query' });
  });

  it('companies 表必须包含 last_searched_at 探测时间戳字段', () => {
    const columns = sql.prepare("PRAGMA table_info('companies')").all() as Array<{ name: string }>;
    const names = columns.map((col) => col.name);
    expect(names).toContain('last_searched_at');
  });

  it('runtime_records 表必须包含 task_type 虚拟生成列', () => {
    const columns = sql.prepare("PRAGMA table_xinfo('runtime_records')").all() as Array<{ name: string }>;
    const names = columns.map((col) => col.name);
    expect(names).toContain('task_type');
  });

  it('支持推荐条目批量写入、状态更新与按状态查询 (ACHIEVED 与 VIEWED)', async () => {
    // 插入前置 job 满足外键约束
    sql.prepare(`
      INSERT INTO jobs (id, payload) VALUES (?, ?)
    `).run(
      UUID2,
      JSON.stringify({
        id: UUID2,
        company: '测试科技',
        contentHash: 'hash-001',
        title: '资深全栈工程师',
        text: '岗位职责与要求',
        status: 'ACTIVE',
        updatedAt: '2026-11-08T00:00:00.000Z',
      }),
    );

    const rec1: Recommendation = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: UUID2,
      score: 95,
      reason: '核心技术栈完美吻合',
      status: 'PENDING',
    };

    const rec2: Recommendation = {
      id: UUID3,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: UUID2,
      score: 60,
      reason: '已阅划走待偏好调整后重评',
      status: 'VIEWED',
    };

    // 批量保存
    await (store as any).saveRecommendations([rec1, rec2]);

    // 查询所有
    const all = await (store as any).listRecommendations();
    expect(all).toHaveLength(2);

    // 将 rec1 状态标记为 ACHIEVED (已投递)
    await (store as any).updateRecommendationStatus(UUID1, 'ACHIEVED');

    const achieved = await (store as any).listRecommendations({ status: 'ACHIEVED' });
    expect(achieved).toHaveLength(1);
    expect(achieved[0].id).toBe(UUID1);
    expect(achieved[0].status).toBe('ACHIEVED');

    const viewed = await (store as any).listRecommendations({ status: 'VIEWED' });
    expect(viewed).toHaveLength(1);
    expect(viewed[0].id).toBe(UUID3);
    expect(viewed[0].status).toBe('VIEWED');
  });
});
