import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  jobSchema,
  jobQuerySchema,
  type Job,
  type JobQuery,
  type JobStorePort,
  toolSpecs,
} from '../src/index.js';

describe('Job Contracts & Direct Apply Links', () => {
  const baseJob = () => ({
    id: randomUUID(),
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    contentHash: 'a'.repeat(64),
    text: 'JD Content Text',
    sourceId: 'manual',
    sourceKey: 'manual',
  });

  describe('jobSchema', () => {
    it('successfully parses real JD campus job with hash fragment detailUrl', () => {
      const jdJob: Job = {
        ...baseJob(),
        title: '物流运营',
        company: '京东',
        platformJobId: '4864',
        detailUrl: 'https://campus.jd.com/#/details?id=4864',
        applyUrl: 'https://campus.jd.com/#/details?id=4864',
        locations: ['广东省-广州市', '北京市', '四川省-成都市', '湖北省-武汉市'],
        categories: ['采销与物流方向', '物流类', '京东物流', '京东集团'],
        responsibilities: '1. 系统参与京东物流仓储供应链、快递快运、运力等业务条线的业务流程...',
        requirements: '1. 统招本科及以上学历在校生，27届优先...',
        status: 'OPEN',
      };

      const result = jobSchema.safeParse(jdJob);
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.title).toBe('物流运营');
      expect(result.data.company).toBe('京东');
      expect(result.data.detailUrl).toBe('https://campus.jd.com/#/details?id=4864');
      expect(result.data.locations).toHaveLength(4);
      expect(result.data.categories).toContain('京东物流');
      expect(result.data.status).toBe('OPEN');
    });

    it('rejects insecure non-HTTPS or credentialed detailUrl', () => {
      const insecureJob = {
        ...baseJob(),
        title: 'Security Engineer',
        company: 'Insecure Corp',
        detailUrl: 'http://campus.example.com/#/details?id=123', // 非 HTTPS
      };
      expect(jobSchema.safeParse(insecureJob).success).toBe(false);

      const credentialedJob = {
        ...baseJob(),
        title: 'Security Engineer',
        company: 'Insecure Corp',
        detailUrl: 'https://user:pass@campus.example.com/#/details?id=123', // 携带凭据
      };
      expect(jobSchema.safeParse(credentialedJob).success).toBe(false);
    });

    it('preserves backwards compatibility with legacy job rows without new fields', () => {
      const legacyJob = {
        ...baseJob(),
        title: 'Legacy Engineer',
        company: 'Legacy Corp',
        url: 'http://legacy.example.com/jobs/1',
        location: { status: 'unknown' },
        salary: { status: 'unknown' },
        sourceId: 'manual',
        sourceKey: 'legacy_key',
      };

      const result = jobSchema.safeParse(legacyJob);
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.locations).toEqual([]);
      expect(result.data.categories).toEqual([]);
      expect(result.data.status).toBe('OPEN');
      expect(result.data.detailUrl).toBeUndefined();
    });

    it('enforces string trim and boundaries', () => {
      const untrimmed = {
        ...baseJob(),
        title: '   Trimmed Title   ',
        company: '   Trimmed Company   ',
      };
      const result = jobSchema.safeParse(untrimmed);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.title).toBe('Trimmed Title');
      expect(result.data.company).toBe('Trimmed Company');

      const emptyTitle = {
        ...baseJob(),
        title: '   ',
        company: 'Valid Company',
      };
      expect(jobSchema.safeParse(emptyTitle).success).toBe(false);
    });
  });

  describe('jobQuerySchema', () => {
    it('applies standard defaults for querying', () => {
      const query = {};
      const result = jobQuerySchema.safeParse(query);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.status).toBe('OPEN');
      expect(result.data.limit).toBe(20);
      expect(result.data.offset).toBe(0);
    });

    it('accepts multi-dimensional recall filters', () => {
      const query: JobQuery = {
        keyword: '物流运营',
        company: '京东',
        location: '广州市',
        status: 'ALL',
        limit: 10,
        offset: 5,
      };
      const result = jobQuerySchema.safeParse(query);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.company).toBe('京东');
      expect(result.data.location).toBe('广州市');
      expect(result.data.status).toBe('ALL');
    });

    it('rejects limit exceeding maximum boundary', () => {
      const invalidQuery = {
        limit: 101,
      };
      expect(jobQuerySchema.safeParse(invalidQuery).success).toBe(false);
    });
  });

  describe('JobStorePort Contract Shape', () => {
    it('adheres to dependency inversion interface requirements', () => {
      // 验证类型能够安全实现接口
      const mockStore: JobStorePort = {
        async upsertJob(_job: Job): Promise<void> {},
        async recallJobs(_query: JobQuery): Promise<Job[]> {
          return [];
        },
        async getJobById(_id: string): Promise<Job | undefined> {
          return undefined;
        },
      };

      expect(typeof mockStore.upsertJob).toBe('function');
      expect(typeof mockStore.recallJobs).toBe('function');
      expect(typeof mockStore.getJobById).toBe('function');
    });
  });

  describe('toolSpecs.get_jobs (Issue #5 Contract)', () => {
    it('is registered as a read-only tool', () => {
      expect(toolSpecs.get_jobs).toBeDefined();
      expect(toolSpecs.get_jobs.write).toBe(false);
    });

    it('validates input query constraints', () => {
      const valid = toolSpecs.get_jobs.input.safeParse({
        company: '京东',
        location: '北京',
        keyword: '物流',
        limit: 15,
      });
      expect(valid.success).toBe(true);
      if (!valid.success) return;
      expect(valid.data.limit).toBe(15);
      expect(valid.data.status).toBe('OPEN');

      const overLimit = toolSpecs.get_jobs.input.safeParse({ limit: 50 });
      expect(overLimit.success).toBe(false);
    });

    it('validates output schema with detailUrl and truncated snippet', () => {
      const output = {
        total: 1,
        jobs: [
          {
            id: randomUUID(),
            company: '京东',
            title: '物流运营',
            detailUrl: 'https://campus.jd.com/#/details?id=4864',
            applyUrl: 'https://campus.jd.com/#/details?id=4864',
            locations: ['广州市', '北京市'],
            salary: '面议',
            status: 'OPEN',
            snippet: '负责物流业务运营...',
          },
        ],
      };
      const result = toolSpecs.get_jobs.output.safeParse(output);
      expect(result.success).toBe(true);
    });
  });
});
