import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  companyDirectorySchema,
  companyDirectoryInputSchema,
  type CompanyDirectory,
  type CompanyDirectoryInput,
  type CompanyStorePort,
} from '../src/index.js';

describe('Company Directory Contracts', () => {
  const baseCompany = () => ({
    id: randomUUID(),
    name: '阿里巴巴',
    aliases: ['阿里', '淘宝', '天猫'],
    campusUrl: 'https://campus-talent.alibaba.com',
    socialUrl: 'https://talent.alibaba.com',
    status: 'VERIFIED' as const,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  describe('companyDirectorySchema', () => {
    it('validates a complete verified company entry', () => {
      const entry = baseCompany();
      const parsed = companyDirectorySchema.parse(entry);
      expect(parsed.name).toBe('阿里巴巴');
      expect(parsed.aliases).toEqual(['阿里', '淘宝', '天猫']);
      expect(parsed.campusUrl).toBe('https://campus-talent.alibaba.com');
      expect(parsed.status).toBe('VERIFIED');
    });

    it('defaults aliases to empty array and status to VERIFIED', () => {
      const minimal = {
        id: randomUUID(),
        name: 'OpenAI',
      };
      const parsed = companyDirectorySchema.parse(minimal);
      expect(parsed.aliases).toEqual([]);
      expect(parsed.status).toBe('VERIFIED');
    });

    it('rejects invalid campusUrl', () => {
      expect(() =>
        companyDirectorySchema.parse({
          id: randomUUID(),
          name: 'Invalid Corp',
          campusUrl: 'not-a-url',
        }),
      ).toThrow();
    });

    it('supports candidate and expired status', () => {
      const candidate = companyDirectorySchema.parse({
        id: randomUUID(),
        name: 'Startup AI',
        status: 'CANDIDATE',
      });
      expect(candidate.status).toBe('CANDIDATE');

      const expired = companyDirectorySchema.parse({
        id: randomUUID(),
        name: 'Defunct Tech',
        status: 'EXPIRED',
      });
      expect(expired.status).toBe('EXPIRED');
    });
  });

  describe('companyDirectoryInputSchema', () => {
    it('allows registration input without id or timestamps', () => {
      const input: CompanyDirectoryInput = {
        name: '腾讯',
        aliases: ['腾讯科技', '腾讯计算机', '鹅厂'],
        campusUrl: 'https://join.qq.com',
        socialUrl: 'https://careers.tencent.com',
      };
      const parsed = companyDirectoryInputSchema.parse(input);
      expect(parsed.name).toBe('腾讯');
      expect(parsed.aliases).toHaveLength(3);
    });
  });

  describe('CompanyStorePort contract shape', () => {
    it('type-checks mock store implementation satisfying CompanyStorePort', async () => {
      const memoryDb = new Map<string, CompanyDirectory>();
      const mockStore: CompanyStorePort = {
        async lookupCompany(nameOrAlias: string) {
          for (const c of memoryDb.values()) {
            if (c.name === nameOrAlias || c.aliases.includes(nameOrAlias)) {
              return c;
            }
          }
          return undefined;
        },
        async registerCompany(input: CompanyDirectoryInput) {
          const existing = await mockStore.lookupCompany(input.name);
          const now = new Date().toISOString();
          const record: CompanyDirectory = {
            id: existing?.id ?? input.id ?? randomUUID(),
            name: input.name,
            aliases: Array.from(new Set([...(existing?.aliases ?? []), ...(input.aliases ?? [])])),
            campusUrl: input.campusUrl ?? existing?.campusUrl,
            socialUrl: input.socialUrl ?? existing?.socialUrl,
            status: input.status ?? existing?.status ?? 'VERIFIED',
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          };
          memoryDb.set(record.id, record);
          return record;
        },
        async listCompanies(limit = 100) {
          return Array.from(memoryDb.values()).slice(0, limit);
        },
      };

      const registered = await mockStore.registerCompany({
        name: '字节跳动',
        aliases: ['字节', 'ByteDance', '今日头条'],
        campusUrl: 'https://jobs.bytedance.com/campus',
      });
      expect(registered.name).toBe('字节跳动');

      const foundByName = await mockStore.lookupCompany('字节跳动');
      expect(foundByName?.id).toBe(registered.id);

      const foundByAlias = await mockStore.lookupCompany('字节');
      expect(foundByAlias?.id).toBe(registered.id);

      const notFound = await mockStore.lookupCompany('不存在的公司');
      expect(notFound).toBeUndefined();
    });
  });
});
