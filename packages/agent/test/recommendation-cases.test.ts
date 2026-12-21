import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../../../apps/server/src/http/app.js';
import { RecommendAgent } from '../src/runtime.js';
import { jobSchema, recommendationStatusSchema, preferenceSchema, resumeSchema } from '@paochi/contracts';
import { SqliteStore } from '../../infrastructure/src/store.js';
import { buildSearchProfile, evaluateMatch, recallCandidates, scoreJobMatch, selectTargetJobsWithLlm } from '../src/recommendation.js';

type Vacancy = [string, string, string, string, 'CLOSED'?];
type Scenario = {
  name: string;
  resume: string;
  intent: string;
  preference: string;
  jobs: [Vacancy, Vacancy, Vacancy, Vacancy, Vacancy];
  selected?: number[];
  rejected?: [number, string][];
};

const cases: Scenario[] = [
  {
    name: '01 AI Agent 实习生',
    resume: '2027届本科在读\n专业技能：Python / TypeScript / LangGraph / RAG / MCP / Tool Call\n实习经历：一段多智能体编排实习',
    intent: 'Agent 开发实习生', preference: '上海/深圳',
    jobs: [
      ['字节跳动', 'Agent 研发实习生', '深圳', 'Python / RAG / Tool Call'],
      ['小红书', 'AI 应用开发实习生', '上海', 'Python / LangGraph / MCP'],
      ['腾讯', '后端开发实习生', '深圳', 'Go / MySQL / Redis'],
      ['影石', '嵌入式驱动实习生', '深圳', 'C / RTOS'],
      ['美团', '前端开发实习生', '北京', 'Vue / CSS'],
    ],
    rejected: [[4, '职能不同'], [5, '职能不同']],
  },
  {
    name: '02 财会总账出纳',
    resume: '2026届本科会计学\n实习经历：费用报销审核、会计凭证装订、银行流水对账、ERP、Excel',
    intent: '总账/出纳实习生', preference: '深圳/广州',
    jobs: [
      ['影石', '总账实习生', '深圳', '月度总账核算、凭证归档、报销审核'],
      ['字节跳动', '财务（境内资金账户）实习生', '深圳', '银行对账、收付款结算'],
      ['某科技公司', '财务顾问/理财销售实习生', '广州', '电话拓客、产品推销，无账务职责'],
      ['某制造企业', '成本会计实习生', '广州', '存货盘点、BOM 成本核算'],
      ['网易', '游戏策划实习生', '广州', ''],
    ],
    selected: [1, 2, 4], rejected: [[3, '缺少收付或账务职责'], [5, '职能不同']],
  },
  {
    name: '03 城市硬约束',
    resume: '2026届本科计算机\n专业技能：Java / Spring / MySQL / Redis / Kafka',
    intent: 'Java 后端开发', preference: '仅限广州，不考虑异地',
    jobs: [
      ['网易', 'Java 后端开发工程师', '广州', 'Java / Spring / MySQL / Redis'],
      ['唯品会', '服务端开发工程师', '广州', 'Java / Kafka / 微服务'],
      ['字节跳动', '后端开发工程师', '北京', 'Java / Redis / Kafka'],
      ['阿里巴巴', 'Java 研发工程师', '杭州', 'Java / Spring / 分布式'],
      ['腾讯', '微信后台开发工程师', '广州', 'C++ / Linux / 高并发'],
    ],
    selected: [1, 2, 5], rejected: [[3, '地点不符'], [4, '地点不符']],
  },
  {
    name: '04 学历门槛',
    resume: '本科计算机科学\n专业技能：Python / PyTorch / 机器学习 / RAG',
    intent: '机器学习算法工程师', preference: '北京',
    jobs: [
      ['字节跳动', '大模型应用算法工程师', '北京', '本科及以上，硕士优先，Python / PyTorch / RAG'],
      ['百度', '深度学习研究员', '北京', '硕士及以上学历，PyTorch'],
      ['腾讯', '混元大模型预训练研究员', '北京', '博士学历要求，PyTorch'],
      ['快手', '推荐算法工程师', '北京', '本科及以上，Python / 机器学习'],
      ['美团', '测试开发工程师', '北京', '本科及以上，Python'],
    ],
    selected: [1, 4], rejected: [[2, '学历不符'], [3, '学历不符'], [5, '职能不同']],
  },
  {
    name: '05 届别校招',
    resume: '2027届硕士在读\n专业技能：Go / Docker / Kubernetes / MySQL',
    intent: '校招后端开发', preference: '上海',
    jobs: [
      ['拼多多', '服务端开发', '上海', '2027届校招，Go / MySQL'],
      ['美团', '基础研发实习生', '上海', '面向全体在校生，Go / Kubernetes'],
      ['京东', '后端开发工程师', '上海', '仅限2026届应届毕业生，Go / MySQL'],
      ['华为', '通用软件开发', '上海', '面向2025-2026届毕业生，Go / Docker'],
      ['字节跳动', '后端开发实习生', '上海', '2027届可转正，Go / Docker / Kubernetes'],
    ],
    selected: [5, 1, 2], rejected: [[3, '届别不符'], [4, '届别不符']],
  },
  {
    name: '06 经验年限',
    resume: '2026届本科在读，无全职经验\n专业技能：SQL / Python / Excel / 数据仓库',
    intent: '数据分析实习生', preference: '杭州',
    jobs: [
      ['阿里巴巴', '商业数据分析实习生', '杭州', 'SQL / Python / Excel'],
      ['网易', '数据分析日常实习生', '杭州', 'SQL / 数据仓库'],
      ['蚂蚁集团', '高级数据分析师', '杭州', '要求3年以上相关工作经验，SQL / Python'],
      ['字节跳动', '数据专家', '杭州', '要求5年以上数据仓库经验，SQL / Spark'],
      ['滴滴', '数据分析工程师', '杭州', '全职社招，非实习/非校招，SQL'],
    ],
    selected: [1, 2], rejected: [[3, '经验不足|非实习岗位'], [4, '经验不足|非实习岗位'], [5, '非实习岗位']],
  },
  {
    name: '07 社招互斥',
    resume: '2020届本科\n工作经历：6 年互联网后端开发经验\n专业技能：Java / Go / Kafka / Redis / 微服务 / 架构设计 / 容灾',
    intent: '高并发后端/架构师', preference: '深圳',
    jobs: [
      ['腾讯', '资深后台架构师', '深圳', '5年以上高并发经验，Go / Redis / 容灾'],
      ['字节跳动', '服务端技术专家', '深圳', '3年以上微服务经验，Java / Kafka / 架构设计'],
      ['华为', '后端开发日常实习生', '深圳', 'Go / Redis'],
      ['美团', '2027 届校园招聘后端开发', '深圳', '仅限全日制应届生，Java / MySQL'],
      ['小红书', '资深服务端研发', '深圳', '5年以上经验，Java / Go / Kafka'],
    ],
    selected: [1, 2, 5], rejected: [[3, '实习身份不符'], [4, '应届身份不符']],
  },
  {
    name: '08 基础架构推断',
    resume: '工作经历：4 年训练平台、分布式对象存储、分布式内存系统研发\n技能清单：C++ / Linux / Kubernetes / 高可用 / 性能优化',
    intent: '', preference: '',
    jobs: [
      ['字节跳动', '基础架构开发工程师', '北京', 'C++ / 分布式存储 / Linux / 性能优化'],
      ['阿里云', '大模型训练平台基础架构工程师', '杭州', 'C++ / Kubernetes / 训练平台'],
      ['腾讯', '后台基础架构开发', '深圳', 'C++ / Linux / 高可用'],
      ['百度', '前端架构师', '北京', 'TypeScript / React'],
      ['美团', '增长策略运营', '北京', ''],
    ],
    selected: [1, 2, 3],
  },
  {
    name: '09 软条件待核实',
    resume: '2026届硕士\n专业技能：C++ / Linux / 低延迟 / 交易系统 / 撮合 / 网络编程',
    intent: '量化开发 / 低延迟 C++', preference: '上海',
    jobs: [
      ['九坤投资', '量化交易系统开发', '上海', 'C++ / Linux / 低延迟 / 撮合'],
      ['幻方量化', '核心研发工程师', '上海', '985/211院校学历，C++ / Linux / 网络编程'],
      ['某高频私募', '超低延迟硬件加速开发', '上海', 'C++ / 低延迟 / FPGA'],
      ['某量化私募', '资深策略开发', '上海', '985/211学历 + FPGA，C++ / 低延迟'],
      ['某券商', '行政前台', '上海', ''],
    ],
  },
  {
    name: '10 状态排除',
    resume: '2027届本科\n专业技能：Python / 自动化测试 / 接口测试 / 性能测试',
    intent: '测试开发实习生', preference: '北京',
    jobs: [
      ['字节跳动', '测试开发实习生', '北京', 'Python / 自动化测试 / 接口测试'],
      ['腾讯', '质量效能测开实习生', '北京', 'Python / 性能测试', 'CLOSED'],
      ['美团', '测试开发实习生', '北京', 'Python / 接口测试'],
      ['快手', '测开实习生', '北京', 'Python / 自动化测试'],
      ['百度', '自动化测试实习生', '北京', 'Python / 自动化测试 / 性能测试'],
    ],
  },
];

function meta() {
  const now = new Date().toISOString();
  return { id: randomUUID(), version: 1, createdAt: now, updatedAt: now };
}

// 离线回放模型的选岗顺序与分数。仅验证管线，语义质量需另跑真实模型。
const responses: [number, number][][] = [
  [[1, 99], [2, 96]], [[1, 96], [2, 93], [4, 74]], [[1, 98], [2, 91], [5, 65]],
  [[1, 96], [4, 93]], [[1, 98], [5, 93], [2, 82]], [[1, 98], [2, 97]],
  [[5, 97], [1, 95], [2, 93]], [[1, 98], [2, 96], [3, 93]], [[1, 98], [2, 85], [3, 72]],
  [[1, 100], [5, 95]],
];

function vacancy([company, title, city, description, status]: Vacancy) {
  const text = [title, description].filter(Boolean).join('\n');
  return jobSchema.parse({ ...meta(), company, title, locations: [city], status, text,
    contentHash: createHash('sha256').update(company + text).digest('hex') });
}

describe('精选直投模型选择', () => {
  it.each(cases)('$name', async scenario => {
    const store = new SqliteStore(':memory:');
    try {
      const index = cases.indexOf(scenario);
      const intent = scenario.intent && '求职意向：' + scenario.intent;
      const resume = resumeSchema.parse({ ...meta(), content: [intent, scenario.resume].filter(Boolean).join('\n') });
      const preference = preferenceSchema.parse({ ...meta(), promptText: intent ? intent + '\n偏好：' + scenario.preference : '' });
      await store.saveResume(resume);
      await store.savePreference(preference);
      const jobs = scenario.jobs.map(vacancy);
      await store.saveJobs(jobs);
      if (index === 9) {
        await store.saveRecommendations([{ ...meta(), jobId: jobs[2].id, status: 'ACHIEVED', score: 90, reason: '已投递' }]);
      }
      const task = await store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: scenario.name,
        payload: { cruise: true, jobIds: jobs.map(j => j.id), excludeJobIds: index === 9 ? [jobs[3].id] : [] } });
      const targets = responses[index].map(([n, score]) => ({
        id: jobs[n - 1].id, score, reason: jobs[n - 1].title + '方向匹配',
        risks: index === 8 && n > 1 ? [n === 2 ? '985/211待核实' : 'FPGA待核实'] : [],
      }));
      const callModel = vi.fn(async (_request: { messages: { content?: string | null }[] }) => ({ text: JSON.stringify({ target_jobs: targets }) }));
      const result = await new RecommendAgent({ store, model: { callModel } }).run(task.id);
      expect(result.status).toBe('SUCCEEDED');
      expect(callModel).toHaveBeenCalledTimes(1);
      const [request] = callModel.mock.calls[0];
      const data = JSON.parse(request.messages[0].content!.split('\n').at(-1)!);
      expect(data.resume).toEqual(resume.content);
      expect(data.preference).toEqual(preference.promptText);
      expect(data.jobs.map((j: { id: string }) => j.id).sort()).toEqual(
        (index === 9 ? [jobs[0], jobs[4]] : jobs).map(j => j.id).sort());
      const saved = await store.listRecommendations({ status: 'PENDING' });
      expect(saved.map(r => jobs.findIndex(j => j.id === r.jobId) + 1).sort())
        .toEqual([...(scenario.selected ?? (index === 8 ? [1, 2, 3] : index === 9 ? [1, 5] : [1, 2]))].sort());
      expect(saved.map(r => [r.jobId, r.score, r.reason])).toEqual(targets.map(t => [t.id, t.score, t.reason]));
      const app = createServerApp({ store, agentUser: { id: 'default', username: 'fixture' } });
      const res = await app.request('/api/v1/recommendations');
      expect(res.status).toBe(200);
      const { data: rows } = await res.json();
      expect(rows.map((r: { score: number; job: { matchScore: number } }) => [r.score, r.job.matchScore]))
        .toEqual(targets.map(t => [t.score, t.score]));
    } finally {
      store.close();
    }
  });

  it('巡航补评将低规则分的异技术栈同城岗送审并保留模型分', async () => {
    const store = new SqliteStore(':memory:');
    try {
      const scenario = cases[2];
      const job = vacancy(scenario.jobs[4]);
      const resume = resumeSchema.parse({ ...meta(), content: scenario.resume });
      const preference = preferenceSchema.parse({ ...meta(), promptText: scenario.intent + '，' + scenario.preference });
      expect(scoreJobMatch(job, { resume, preference })).toBeLessThan(60);
      await store.saveJobs([job]);
      await store.saveResume(resume);
      await store.savePreference(preference);
      const callModel = vi.fn(async () => ({ text: JSON.stringify({
        target_jobs: [{ id: job.id, score: 65, reason: '同城后台开发，语言需迁移', risks: ['C++'] }],
      }) }));
      const app = createServerApp({ store, agentUser: { id: 'default', username: 'fixture' }, enableLiveSearch: true,
        model: { callModel } as unknown as Parameters<typeof createServerApp>[0]['model'] });
      const response = await app.request('/api/v1/cruise/trigger', { method: 'POST', body: '{}' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { pushedCount: 1 } });
      expect(callModel).toHaveBeenCalledTimes(1);
      expect(await store.listRecommendations()).toMatchObject([{ jobId: job.id, score: 65 }]);
    } finally {
      store.close();
    }
  });

  it('默认隐藏 DISMISSED，召回时连同其他历史状态一起排除', async () => {
    const store = new SqliteStore(':memory:');
    try {
      const jobs = cases[0].jobs.map(vacancy);
      await store.saveJobs(jobs);
      const statuses = ['DISMISSED', 'PENDING', 'VIEWED', 'ACHIEVED'] as const;
      await store.saveRecommendations(statuses.map((status, n) => ({
        ...meta(), jobId: jobs[n].id, score: 90, reason: '历史', status: recommendationStatusSchema.parse(status),
      })));
      expect(await store.listRecommendations()).toHaveLength(3);
      expect(await store.listRecommendations({ includeDismissed: true })).toHaveLength(4);
      const task = await store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: '状态过滤' });
      expect((await recallCandidates({ store }, task)).map(j => j.id)).toEqual([jobs[4].id]);
    } finally {
      store.close();
    }
  });

  it('仅取十岗，按最高分去重，丢弃幻觉与越界 ID，最多三项', async () => {
    const jobs = cases.flatMap(c => c.jobs).slice(0, 11).map(vacancy);
    const item = (n: number, score: number) => ({ id: jobs[n]?.id ?? randomUUID(), score, reason: '匹配', risks: [] });
    const invoker = vi.fn(async (prompt: string) => JSON.stringify({
      target_jobs: [item(0, 1), item(10, 100), item(11, 100), item(1, 82.6), item(2, 70), item(3, 40), item(0, 105)],
    }));
    const result = await selectTargetJobsWithLlm({ jobs, invoker });
    expect(invoker.mock.calls[0][0]).not.toContain(jobs[10].id);
    expect(result).toEqual([item(0, 100), item(1, 83), item(2, 70)]);
  });

  it('模型明确拒选时保留空数组，异常与超时才启用规则兜底', async () => {
    const scenario = cases[0];
    const input = { jobs: scenario.jobs.map(vacancy),
      resume: resumeSchema.parse({ ...meta(), content: scenario.resume }),
      preference: preferenceSchema.parse({ ...meta(), promptText: scenario.intent }) };
    expect(await selectTargetJobsWithLlm({ ...input, invoker: async () => '{"target_jobs":[]}' })).toEqual([]);
    const fallback = await selectTargetJobsWithLlm({ ...input, invoker: async () => { throw new Error('offline'); } });
    expect(fallback.length).toBeGreaterThan(0);
    expect(await selectTargetJobsWithLlm({ ...input, timeoutMs: 5, invoker: () => new Promise(() => {}) })).toEqual(fallback);
  });
});

// 保留旧规则实验及原始断言，供独立对照。
if (process.env.PAOCHI_LEGACY_RULES === '1') describe('精选直投规则分回归', () => {
  it.each(cases)('$name', async scenario => {
    const store = new SqliteStore(':memory:');
    try {
      const id = scenario.name.slice(0, 2);
      const intent = scenario.intent && '求职意向：' + scenario.intent;
      await store.saveResume(resumeSchema.parse({
        ...meta(), content: [intent, scenario.resume].filter(Boolean).join('\n'),
      }));
      await store.savePreference(preferenceSchema.parse({
        ...meta(), promptText: intent ? intent + '\n偏好：' + scenario.preference : '',
      }));
      const jobs = scenario.jobs.map(([company, title, city, description, status]) => {
        const text = [title, description].filter(Boolean).join('\n');
        return jobSchema.parse({
          ...meta(), company, title, locations: [city], status, text,
          contentHash: createHash('sha256').update(company + text).digest('hex'),
        });
      });
      await store.saveJobs(jobs);
      if (id === '10') {
        await store.saveRecommendations([{ ...meta(), jobId: jobs[2].id, status: 'ACHIEVED', reason: '已投递', score: 90 }]);
      }
      const task = await store.createTask({
        sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: scenario.name,
        payload: { cruise: true, excludeJobIds: id === '10' ? [jobs[3].id] : [] },
      });
      const recalled = await recallCandidates({ store }, task);
      const context = { resume: await store.getLatestResume(), preference: await store.getLatestPreference() };
      const profile = buildSearchProfile(context);
      const rows = jobs.map((original, i) => {
        const candidate = recalled.find(job => job.id === original.id);
        const job = candidate ?? original;
        const { score, evidence: { matched, gaps } } = evaluateMatch(job, profile);
        expect.soft(scoreJobMatch(job, { ...context, profile })).toBe(score);
        return { n: i + 1, name: job.company + '·' + job.title, score, matched, gaps, recalled: !!candidate };
      });
      const ranked = rows.filter(r => r.recalled).sort((a, b) => b.score - a.score);
      // 历史巡航初筛 60，复核后 80。这里只用真实规则分模拟精选，不伪造模型分。
      const selected = ranked.filter(r => r.score >= 80).map(r => r.n);
      console.log(scenario.name, profile.roles, profile.year, profile.experience,
        '初筛', ranked.filter(r => r.score >= 60).map(r => r.n), '规则精选', selected);
      for (const r of rows) {
        console.log(id, r.n, r.name, r.score, 'matched=' + r.matched.join('/'), 'gaps=' + r.gaps.join('/'),
          !r.recalled ? '未召回' : selected.includes(r.n) ? '入选' : '落选');
      }

      const score = (n: number) => rows[n - 1].score;
      const gaps = (n: number) => rows[n - 1].gaps;
      if (scenario.selected) expect.soft([...selected].sort()).toEqual([...scenario.selected].sort());
      for (const [n, reason] of scenario.rejected ?? []) {
        expect.soft(selected).not.toContain(n);
        expect.soft(gaps(n).some(g => reason.split('|').includes(g)), n + ' 应命中 ' + reason).toBe(true);
        if (id === '01' || id === '03') expect.soft(score(n)).toBeLessThanOrEqual(49);
      }
      if (id === '01') expect.soft(selected.slice(0, 2).sort()).toEqual([1, 2]);
      if (id === '03') expect.soft(Math.min(score(1), score(2), score(5))).toBeGreaterThan(Math.max(score(3), score(4)));
      if (id === '04') expect.soft(gaps(1)).not.toContain('学历不符');
      if (id === '08') expect.soft(profile.roles[0]).toBe('基础架构开发');
      if (id === '09') {
        const school = '院校要求待核实', fpga = 'FPGA经验待核实';
        expect.soft(gaps(1)).toEqual([]);
        expect.soft(gaps(2)).toEqual([school]);
        expect.soft(gaps(3)).toEqual([fpga]);
        expect.soft([...gaps(4)].sort()).toEqual([school, fpga].sort());
        for (const n of [2, 3]) {
          expect.soft(score(n)).toBeLessThanOrEqual(74);
          expect.soft(score(1)).toBeGreaterThan(score(n));
          expect.soft(score(n)).toBeGreaterThanOrEqual(score(4));
        }
        expect.soft(score(4)).toBeLessThanOrEqual(69);
        expect.soft(score(4)).toBeGreaterThan(score(5));
      }
      if (id === '10') {
        expect.soft(recalled.map(job => job.id).sort()).toEqual([jobs[0].id, jobs[4].id].sort());
        expect.soft(score(2)).toBe(0);
      }
    } finally {
      store.close();
    }
  });
});
