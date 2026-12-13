import { describe, it, expect } from 'vitest';
import {
  SYSTEM_BACKGROUND_SESSION_ID,
  memoryStateSchema,
  negativeExclusionSchema,
  memoryRewriteInputSchema,
  memoryRewriteOutputSchema,
} from '../src/index.js';

const UUID1 = '00000000-0000-4000-8000-000000000001';
const UUID2 = '00000000-0000-4000-8000-000000000002';
const UUID3 = '00000000-0000-4000-8000-000000000003';

describe('记忆系统契约与实体规范验收', () => {
  it('系统后台专属会话标识必须为合法的全零 UUID', () => {
    expect(SYSTEM_BACKGROUND_SESSION_ID).toBe('00000000-0000-0000-0000-000000000000');
  });

  it('MemoryState 契约必须严格约束 summary 文本与非负整数游标 through', () => {
    const valid = memoryStateSchema.parse({
      summary: '会话已压缩至第5轮',
      through: 5,
    });
    expect(valid.summary).toBe('会话已压缩至第5轮');
    expect(valid.through).toBe(5);

    // 负数游标应报错
    expect(() =>
      memoryStateSchema.parse({
        summary: '非法游标',
        through: -1,
      }),
    ).toThrow();

    // 浮点数游标应报错
    expect(() =>
      memoryStateSchema.parse({
        summary: '非法游标',
        through: 2.5,
      }),
    ).toThrow();
  });

  it('NegativeExclusion 必须仅允许 ACHIEVED 状态，且公司必填', () => {
    const valid1 = negativeExclusionSchema.parse({
      id: UUID1,
      jobId: UUID2,
      company: '腾讯',
      title: '前端工程师',
      status: 'ACHIEVED',
      reason: '已完成投递',
    });
    expect(valid1.status).toBe('ACHIEVED');

    // 不支持 PENDING、VIEWED 或 DISLIKE 作为排除项
    expect(() =>
      negativeExclusionSchema.parse({
        id: UUID1,
        jobId: UUID2,
        company: '快手',
        status: 'PENDING',
      }),
    ).toThrow();

    expect(() =>
      negativeExclusionSchema.parse({
        id: UUID1,
        jobId: UUID2,
        company: '字节跳动',
        status: 'DISLIKE',
      }),
    ).toThrow();

    // 缺失 company 应报错
    expect(() =>
      negativeExclusionSchema.parse({
        id: UUID1,
        jobId: UUID2,
        company: '',
        status: 'ACHIEVED',
      }),
    ).toThrow();
  });

  it('MemoryRewriteInput 必须完整包含动态偏好、企业与已投排除列表', () => {
    const input = {
      preference: {
        id: UUID1,
        version: 1,
        createdAt: '2026-11-08T00:00:00.000Z',
        updatedAt: '2026-11-08T00:00:00.000Z',
        promptText: '只看前端开发与 TypeScript 相关岗位，避开外包',
      },
      company: {
        id: UUID3,
        name: '阿里巴巴',
        aliases: ['阿里', 'Alibaba'],
        status: 'VERIFIED',
        campusUrl: 'https://talent.alibaba.com',
        createdAt: '2026-11-08T00:00:00.000Z',
        updatedAt: '2026-11-08T00:00:00.000Z',
      },
      negativeExclusions: [
        {
          id: UUID1,
          jobId: UUID2,
          company: '阿里巴巴',
          title: 'Java架构师',
          status: 'ACHIEVED',
        },
      ],
    };

    const parsed = memoryRewriteInputSchema.parse(input);
    expect(parsed.company.name).toBe('阿里巴巴');
    expect(parsed.preference.promptText).toContain('TypeScript');
    expect(parsed.negativeExclusions).toHaveLength(1);
    expect(parsed.negativeExclusions[0].status).toBe('ACHIEVED');
  });

  it('MemoryRewriteOutput 必须包含非空 reason、payload 与 dedupeKey', () => {
    const output = {
      reason: '针对阿里巴巴官方招聘门户探索前端岗位；排除不感兴趣的岗位 [Java架构师]',
      payload: {
        company: '阿里巴巴',
        keywords: ['前端', 'TypeScript'],
        excludeJobIds: [UUID2],
      },
      dedupeKey: `default_search_${UUID3}_20261108`,
    };

    const parsed = memoryRewriteOutputSchema.parse(output);
    expect(parsed.reason).toContain('针对阿里巴巴');
    expect(parsed.payload.company).toBe('阿里巴巴');
    expect(parsed.dedupeKey).toBeDefined();

    // 空 reason 应报错
    expect(() =>
      memoryRewriteOutputSchema.parse({
        ...output,
        reason: '',
      }),
    ).toThrow();
  });
});
