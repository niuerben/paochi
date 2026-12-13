import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SYSTEM_BACKGROUND_SESSION_ID,
  type Preference,
  type Recommendation,
  type CompanyDirectory,
} from '@paochi/contracts';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { DefaultTaskGenerator } from '../src/scheduler.js';

const UUID1 = '00000000-0000-4000-8000-000000000001';
const UUID2 = '00000000-0000-4000-8000-000000000002';
const UUID3 = '00000000-0000-4000-8000-000000000003';
const UUID4 = '00000000-0000-4000-8000-000000000004';

describe('DefaultTaskGenerator: 记忆提取与后台默认任务生成红灯验收 (AC-MEM-03 & AC-SERVER-03)', () => {
  let directory: string;
  let dbPath: string;
  let store: SqliteStore;
  let sql: DatabaseSync;
  let generator: DefaultTaskGenerator;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-mem-gen-'));
    dbPath = join(directory, 'app.sqlite');
    store = new SqliteStore(dbPath);
    sql = new DatabaseSync(dbPath);
    generator = new DefaultTaskGenerator({ store });
  });

  afterEach(() => {
    sql?.close();
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('必须能纯函数式重写记忆为 task.reason 自然语言与结构化 payload', () => {
    const preference: Preference = {
      id: UUID1,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      promptText: '资深全栈工程师，目标城市：深圳、广州，技术栈：React, Node.js，避开外包',
    };

    const company: CompanyDirectory = {
      id: UUID3,
      name: '腾讯',
      aliases: ['腾讯科技', '鹅厂'],
      campusUrl: 'https://join.qq.com',
      status: 'VERIFIED',
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
    };

    const negativeExclusions = [
      {
        id: UUID4,
        jobId: UUID2,
        company: '腾讯',
        title: '游戏运维工程师',
        status: 'ACHIEVED' as const,
        reason: '已完成投递',
      },
    ];

    const result = generator.rewriteDefaultSearchTask({
      preference,
      company,
      negativeExclusions,
    });

    expect(result.reason).toContain('腾讯');
    expect(result.reason).toContain('游戏运维工程师');
    expect(result.payload.company).toBe('腾讯');
    expect(result.dedupeKey).toBeDefined();
  });

  it('自动选取最久未探测企业，融合偏好提示词与 ACHIEVED 已投记忆生成后台任务', async () => {
    // 1. 设置企业探测时间戳：全量默认置为未来，阿里置为更早 (10月)，腾讯置为次之 (11月)
    sql.prepare(`UPDATE companies SET last_searched_at = '2026-12-01T00:00:00.000Z'`).run();
    sql.prepare(`
      UPDATE companies SET last_searched_at = '2026-11-01T00:00:00.000Z' WHERE name = '腾讯'
    `).run();
    sql.prepare(`
      UPDATE companies SET last_searched_at = '2026-10-01T00:00:00.000Z' WHERE name = '阿里巴巴'
    `).run();

    // 2. 预置动态求职偏好提示词 (preferences)
    const preference: Preference = {
      id: UUID3,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      promptText: '前端开发专家，期望岗位：资深前端工程师，避开纯运维岗',
    };
    await store.savePreference(preference);

    // 3. 预置关联 Job 与已投记忆 (前置 job 满足外键)
    await store.upsertJob({
      id: UUID4,
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      company: '阿里巴巴',
      contentHash: 'hash_achieved_01',
      title: 'C++服务端开发',
      text: 'C++岗位要求',
      status: 'OPEN',
    });

    const achievedRec: Recommendation = {
      id: '00000000-0000-4000-8000-000000000005',
      version: 1,
      createdAt: '2026-11-08T00:00:00.000Z',
      updatedAt: '2026-11-08T00:00:00.000Z',
      jobId: UUID4,
      score: 50,
      reason: '已投递',
      status: 'ACHIEVED',
    };
    await store.saveRecommendations([achievedRec]);

    // 4. 执行后台默认任务生成
    const task = await generator.generateDefaultSearchTask();

    // 5. 校验 Task 属性
    expect(task.type).toBe('SEARCH_JOB');
    expect(task.sessionId).toBe(SYSTEM_BACKGROUND_SESSION_ID);
    expect(task.status).toBe('QUEUED');
    expect(task.reason).toContain('阿里巴巴'); // 优先命中更久未探索的阿里
    expect(task.reason).toContain('C++服务端开发'); // 必须包含 ACHIEVED 已投排除岗位
    expect(task.payload.company).toBe('阿里巴巴');

    // 6. 校验任务成功推入 SQLite 双队列存储并可被 claimNextTask 认领
    const next = await store.claimNextTask(['SEARCH_JOB'], 1000);
    expect(next).toBeDefined();
    expect(next?.task.id).toBe(task.id);
  });
});
