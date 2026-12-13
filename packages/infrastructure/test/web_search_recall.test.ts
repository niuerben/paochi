import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  webSearchOutputSchema,
  type CompanyDirectory,
  type CompanyStorePort,
  type WebSearchInput,
  type WebSearchOptions,
  type WebSearchOutput,
} from '@paochi/contracts';
import * as browserModule from '../src/browser.js';

const { webSearch } = browserModule as unknown as {
  webSearch: (input: WebSearchInput, options?: WebSearchOptions) => Promise<WebSearchOutput>;
};

describe('webSearch: 本地企业目录前置拦截与召回驱动 (AC-INFRA-09)', () => {
  const originalFetch = globalThis.fetch;
  const originalEnvKey = process.env.SEARCH_API_KEY;

  let mockCompanyStore: CompanyStorePort;

  beforeEach(() => {
    process.env.SEARCH_API_KEY = 'test-serper-key-12345';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        searchParameters: { q: 'mock', num: 10 },
        organic: [
          {
            title: '搜索引擎返回的外网结果',
            link: 'https://example.com/jobs/1',
            snippet: '在线搜索兜底结果',
          },
        ],
      }),
    });

    const directory = new Map<string, CompanyDirectory>([
      [
        'tencent',
        {
          id: 'tencent',
          name: '腾讯',
          aliases: ['腾讯科技', '鹅厂'],
          campusUrl: 'https://join.qq.com',
          socialUrl: 'https://careers.tencent.com',
          status: 'VERIFIED',
        },
      ],
      [
        'alibaba',
        {
          id: 'alibaba',
          name: '阿里巴巴',
          aliases: ['阿里', '淘宝', '天猫'],
          campusUrl: 'https://campus-talent.alibaba.com',
          socialUrl: 'https://talent.alibaba.com',
          status: 'VERIFIED',
        },
      ],
    ]);

    mockCompanyStore = {
      async lookupCompany(nameOrAlias: string) {
        for (const item of directory.values()) {
          if (item.name === nameOrAlias || item.aliases.includes(nameOrAlias)) {
            return item;
          }
        }
        return undefined;
      },
      async registerCompany(company) {
        throw new Error('Not implemented in mock');
      },
      async listCompanies() {
        return Array.from(directory.values());
      },
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env.SEARCH_API_KEY = originalEnvKey;
    vi.restoreAllMocks();
  });

  it('TC-RECALL-01: 命中企业全名时短路直出权威入口，杜绝网络请求 (Fast-Path)', async () => {
    const res = await webSearch(
      { query: '腾讯校招实习招聘官网' },
      { companyStore: mockCompanyStore },
    );

    // 1. 验证没有发起任何网络请求
    expect(globalThis.fetch).not.toHaveBeenCalled();

    // 2. 验证返回状态与权威 URL 直出
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    expect(webSearchOutputSchema.safeParse(res).success).toBe(true);
    expect(res.results.length).toBeGreaterThanOrEqual(1);

    const hit = res.results[0];
    expect(hit.url).toBe('https://join.qq.com');
    expect(hit.title).toContain('腾讯');
    expect(hit.domainMatch).toBe(true);
    expect(hit.isJobHub).toBe(true);
  });

  it('TC-RECALL-02: 命中企业别名时准确召回对应大厂官方招聘门户', async () => {
    const res = await webSearch(
      { query: '阿里 2026届 算法实习' },
      { companyStore: mockCompanyStore },
    );

    // 命中别名“阿里”直接短路，不发网络请求
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    const hit = res.results[0];
    expect(hit.url).toBe('https://campus-talent.alibaba.com');
    expect(hit.title).toContain('阿里巴巴');
    expect(hit.domainMatch).toBe(true);
  });

  it('TC-RECALL-03: 未收录企业平滑穿透至真实在线搜索引擎 (Fallback)', async () => {
    const res = await webSearch(
      { query: '未知的火星初创独角兽 AI 招聘' },
      { companyStore: mockCompanyStore },
    );

    // 本地未收录，必须穿透调用真实 fetch 发起外部搜索
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    expect(res.results[0].title).toBe('搜索引擎返回的外网结果');
    expect(res.results[0].url).toBe('https://example.com/jobs/1');
  });

  it('TC-RECALL-04: 未提供 companyStore 时保持完全向后兼容', async () => {
    const res = await webSearch({ query: '腾讯 官网' });

    // 未注入 companyStore 时正常发起 fetch
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('SUCCESS');
  });
  it('TC-RECALL-05: 在线搜索未知公司后自动沉淀注册到本地目录 (自动回写闭环)', async () => {
    // 模拟搜索 bilibili 返回其官方招聘结果
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        searchParameters: { q: 'bilibili 招聘', num: 10 },
        organic: [
          {
            title: '哔哩哔哩招聘 - bilibili 校园招聘官网',
            link: 'https://jobs.bilibili.com/campus',
            snippet: '哔哩哔哩官方招聘门户，寻找热爱 ACG 与技术的小伙伴。',
          },
        ],
      }),
    });

    // 内存动态仓储支持 registerCompany
    const memoryDb = new Map<string, CompanyDirectory>();
    const dynamicStore: CompanyStorePort = {
      async lookupCompany(nameOrAlias: string) {
        for (const item of memoryDb.values()) {
          if (item.name === nameOrAlias || item.aliases.includes(nameOrAlias)) {
            return item;
          }
        }
        return undefined;
      },
      async registerCompany(input) {
        const record: CompanyDirectory = {
          id: input.id ?? 'bilibili-id',
          name: input.name,
          aliases: input.aliases ?? [input.name],
          campusUrl: input.campusUrl,
          socialUrl: input.socialUrl,
          status: input.status ?? 'CANDIDATE',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        memoryDb.set(record.id, record);
        return record;
      },
      async listCompanies() {
        return Array.from(memoryDb.values());
      },
    };

    // 首次搜索：库中没有，触发外网 fetch 并自动回写
    expect(await dynamicStore.lookupCompany('bilibili')).toBeUndefined();
    const res1 = await webSearch({ query: 'bilibili 招聘' }, { companyStore: dynamicStore });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(res1.status).toBe('SUCCESS');

    // 验证库中已自动沉淀新增 bilibili
    const saved = await dynamicStore.lookupCompany('bilibili');
    expect(saved).toBeDefined();
    expect(saved?.campusUrl).toBe('https://jobs.bilibili.com/campus');

    // 第二次搜索：库中已存在，直接短路直出，不再触发 fetch
    (globalThis.fetch as any).mockClear();
    const res2 = await webSearch({ query: 'bilibili 招聘' }, { companyStore: dynamicStore });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(res2.status).toBe('SUCCESS');
    if (res2.status === 'SUCCESS') {
      expect(res2.results[0].url).toBe('https://jobs.bilibili.com/campus');
    }
  });
  it('TC-RECALL-06: 当企业同时具备校招官网、实习专线与ATS系统时，全量生成多条候选供模型决策', async () => {
    const memoryDb = new Map<string, CompanyDirectory>([
      [
        'nio',
        {
          id: 'nio',
          name: '蔚来',
          aliases: ['NIO', '蔚来汽车'],
          campusUrl: 'https://campus.nio.com',
          internshipUrl: 'https://nio.jobs.feishu.cn/intern',
          atsUrl: 'https://nio.jobs.feishu.cn/intern',
          socialUrl: 'https://nio.jobs.feishu.cn',
          status: 'VERIFIED',
        },
      ],
    ]);

    const store: CompanyStorePort = {
      async lookupCompany(nameOrAlias: string) {
        for (const item of memoryDb.values()) {
          if (item.name === nameOrAlias || item.aliases.includes(nameOrAlias)) {
            return item;
          }
        }
        return undefined;
      },
      async registerCompany() { throw new Error('Not implemented'); },
      async listCompanies() { return Array.from(memoryDb.values()); },
    };

    const res = await webSearch({ query: '蔚来 招聘' }, { companyStore: store });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(res.status).toBe('SUCCESS');
    if (res.status !== 'SUCCESS') return;

    // 验证多路候选全部产出且完成去重 (飞书直聘 + 官网大厅)
    expect(res.results.length).toBeGreaterThanOrEqual(2);
    const urls = res.results.map((r) => r.url);
    expect(urls).toContain('https://nio.jobs.feishu.cn/intern');
    expect(urls).toContain('https://campus.nio.com');

    // 验证卡片标题具备明确语义标签
    expect(res.results.some((r) => r.title.includes('实习'))).toBe(true);
    expect(res.results.some((r) => r.title.includes('校园招聘门户'))).toBe(true);
  });
});
