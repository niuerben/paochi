import {
  type Job,
  type Task,
  type JobStorePort,
  type RecommendationStorePort,
  type PreferenceStorePort,
  type ResumeStorePort,
  type Preference,
  type Resume,
} from '@paochi/contracts';

import { extractEvidence } from '../../infrastructure/src/resume-analyzer.js';

export interface CoarseRankingContext {
  profile?: ReturnType<typeof buildSearchProfile>;
  preference?: Preference | null;
  resume?: Resume | null;
  criteria?: {
    preferredCity?: string;
    city?: string;
    keywords?: string[];
    category?: string;
    [key: string]: unknown;
  };
  targetRole?: string;
}

export interface CoarseScoreBreakdown {
  score: number;
  keywordScore: number;
  cityScore: number;
  freshnessScore: number;
  categoryScore: number;
}

const COMMON_CITIES = ['北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '南京', '西安', '苏州', '重庆', '天津', '长沙', '厦门'];


function extractCities(text?: string): string[] {
  if (!text) return [];
  return COMMON_CITIES.filter((city) => text.includes(city));
}

function extractRoles(text = ''): string[] {
  const roles = text.split(/[。；;\n]/).filter(line => !/^(偏好|优先有|技术栈|掌握|熟悉|不考虑)/.test(line.trim()))
    .flatMap(line => line.split(/[、，,|/]/)).map(s => s.trim()
    .replace(/^(?:意向岗位|求职意向|目标岗位|期望|希望|寻找|想找|只看|优先考虑|倾向|应聘|想做|求职|找工作|找)\s*[:：]?\s*/, '')
    .replace(/(?:岗位|职位|岗|日常实习|实习生|实习|方向|工作)$/, '').trim());
  return roles.filter(s => s.length >= 2 && s.length <= 24 && !COMMON_CITIES.includes(s) &&
    !/^(?:优先|偏好|不|排除|拒绝|只要|技术栈|要求|熟悉|熟练|掌握|薪资|城市|地点|默认|期望|本科|硕士|全职|兼职|校招|社招|远程|20\d\d)|公司|实践|经验|薪|不限/.test(s));
}

function extractKeywords(text = ''): string[] {
  const roles = extractRoles(text);
  const tokens = text.match(/[a-z][a-z0-9+#.]{1,24}/gi) ?? [];
  return [...new Set([...roles, ...tokens].map(s => s.toLowerCase()))];
}

export function buildSearchProfile(context: CoarseRankingContext) {
  const pref = context.preference?.promptText ?? '';
  const resume = context.resume as (Resume & { analysis?: {
    direction: string; fitRoles: string[]; tags: string[]; fileName: string;
  } }) | undefined;
  const analysis = resume?.analysis;
  const content = resume?.content ?? '';
  const evidence = extractEvidence(content, analysis?.fileName);
  const preferred = context.targetRole ? [context.targetRole] : extractRoles(pref);
  const inferred = analysis && analysis.direction !== '待确认' ? [analysis.direction, ...analysis.fitRoles] : [];
  const roles = [...preferred, ...evidence.roles, ...inferred].filter((role, index, all) =>
    role.trim() && all.findIndex(other => other.toLowerCase().replace(/\s+/g, '') ===
      role.toLowerCase().replace(/\s+/g, '')) === index).slice(0, 8);
  // 保留正文高频词的位置，长短语标签不能挤掉短职位名的证据。
  const terms = [...new Set([...evidence.terms.slice(0, 6), ...(analysis?.tags ?? []), ...evidence.terms])].slice(0, 32);
  const education = content.split('\n').find(line => /本科|硕士|大学|学院/.test(line) && /20\d\d.*[-—–至].*20\d\d/.test(line));
  const year = pref.match(/(20\d\d)\s*届/)?.[1] ?? education?.match(/[-—–至]+\s*(20\d\d)/)?.[1];
  const keywords = roles.length ? roles : terms.slice(0, 4);
  return { roles, terms, keywords, year, preference: pref, degree: content.match(/博士|硕士|本科|大专/)?.[0],
    resumeVersion: resume?.version, preferenceVersion: context.preference?.version };
}

/**
 * 阶段一：多路候选召回流水线（总池 <= 200）
 */
export async function recallCandidates(
  deps: {
    store: JobStorePort & Partial<RecommendationStorePort> & Partial<PreferenceStorePort> & Partial<ResumeStorePort>;
    jobStore?: JobStorePort;
  },
  task: Task,
  ids?: string[],
): Promise<Job[]> {
  const store = deps.jobStore ?? deps.store;
  if (!store || typeof store.getJobById !== 'function' || typeof store.recallJobs !== 'function') {
    throw new Error('JOB_STORE_REQUIRED');
  }

  // 1. 构建黑名单与已投递排除集合
  const excludedSet = new Set<string>();
  if (Array.isArray(task.payload.excludeJobIds)) {
    for (const id of task.payload.excludeJobIds) {
      if (typeof id === 'string') excludedSet.add(id);
    }
  }

  const recStore = deps.store as unknown as RecommendationStorePort;
  if (typeof recStore.listRecommendations === 'function') {
    const achieved = await recStore.listRecommendations({ status: 'ACHIEVED' });
    for (const r of achieved) {
      excludedSet.add(r.jobId);
    }
  }

  const candidateMap = new Map<string, Job>();

  const addJob = (job?: Job | null) => {
    if (!job || job.status !== 'OPEN' || excludedSet.has(job.id)) return;
    if (candidateMap.size < 200 && !candidateMap.has(job.id)) {
      candidateMap.set(job.id, job);
    }
  };

  // 2. 增量优先路：直接指定 ID 或企业新发现岗位
  const requestedIds = ids ?? (Array.isArray(task.payload.jobIds)
    ? (task.payload.jobIds.filter((id): id is string => typeof id === 'string'))
    : undefined);

  if (requestedIds && requestedIds.length > 0) {
    const loaded = await Promise.all([...new Set(requestedIds)].map((id) => store.getJobById(id)));
    for (const job of loaded) addJob(job);
    // 已核实的巡航批次不混入历史无关岗位。
    if (task.payload.cruise) return [...candidateMap.values()];
  }

  const targetCompany = typeof task.payload.company === 'string' ? task.payload.company : undefined;
  if (targetCompany && candidateMap.size < 200) {
    const companyJobs = await store.recallJobs({ company: targetCompany, status: 'OPEN', limit: 50, offset: 0 });
    for (const job of companyJobs) addJob(job);
  }

  // 3. 偏好意向路：基于 Preference 关键词与目标城市召回
  let preference: Preference | null = null;
  const prefStore = deps.store as unknown as PreferenceStorePort;
  if (typeof prefStore.getLatestPreference === 'function') {
    preference = await prefStore.getLatestPreference() ?? null;
  }

  if (preference?.promptText && candidateMap.size < 200) {
    const promptCities = extractCities(preference.promptText);
    for (const city of promptCities.slice(0, 2)) {
      if (candidateMap.size >= 200) break;
      const cityJobs = await store.recallJobs({ location: city, status: 'OPEN', limit: 50, offset: 0 });
      for (const job of cityJobs) addJob(job);
    }

    const promptKeywords = extractKeywords(preference.promptText);
    for (const kw of promptKeywords.slice(0, 3)) {
      if (candidateMap.size >= 200) break;
      const kwJobs = await store.recallJobs({ keyword: kw, status: 'OPEN', limit: 50, offset: 0 });
      for (const job of kwJobs) addJob(job);
    }
  }

  // 4. 简历技能路：基于 active Resume 核心技术栈召回
  let resume: Resume | null = null;
  const resStore = deps.store as unknown as ResumeStorePort;
  if (typeof resStore.getLatestResume === 'function') {
    resume = await resStore.getLatestResume() ?? null;
  }

  if (resume?.content && candidateMap.size < 200) {
    const { roles, terms } = buildSearchProfile({ preference, resume });
    const resumeSkills = [...roles, ...terms];
    for (const skill of resumeSkills.slice(0, 3)) {
      if (candidateMap.size >= 200) break;
      const skillJobs = await store.recallJobs({ keyword: skill, status: 'OPEN', limit: 50, offset: 0 });
      for (const job of skillJobs) addJob(job);
    }
  }

  // 5. 活跃兜底路：信息较少时按 updated_at 倒序补足活跃岗位
  if (candidateMap.size < 200) {
    const fallbackJobs = await store.recallJobs({ status: 'OPEN', limit: 100, offset: 0 });
    for (const job of fallbackJobs) addJob(job);
  }

  return Array.from(candidateMap.values()).slice(0, 200);
}

/** 目标职务、实际职责与申请资格分开计分。没有任何匹配证据时不给基础分。 */
export function scoreJobMatch(job: Job, context: CoarseRankingContext): number {
  const profile = context.profile ?? buildSearchProfile(context);
  const { roles, terms, year, degree, preference } = profile;
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const title = normalize(job.title);
  const jd = normalize(job.text);
  const mainTitle = title.replace(/[(【][^)】]*[)】]/g, '').split(/[-—|]/)[0] || title;
  const includes = (text: string, token: string) => {
    if (!/^[a-z]{2,}$/i.test(token)) return normalize(text).includes(normalize(token));
    return new RegExp('(?:^|[^a-z])' + token + '(?:s)?(?:[^a-z]|$)', 'i').test(text);
  };

  let intent = 0;
  for (const [i, role] of roles.entries()) {
    const key = normalize(role);
    const stem = key.replace(/(?:工程师|专员|助理|实习生|经理|人员|岗位)$/, '').replace(/(?:开发|研发)$/, '');
    const occupationKey = key.replace(/实习生$/, '');
    if (occupationKey.length < 2) continue;
    const direct = mainTitle.includes(occupationKey);
    const related = stem.length >= 2 && mainTitle.includes(stem) &&
      !mainTitle.slice(mainTitle.indexOf(stem) + stem.length).match(/^(系统|平台|软件|工具|业务线)/);
    const weight = i === 0 ? 1 : i < 4 ? 0.93 : 0.85;
    intent = Math.max(intent, weight * (direct ? 65 : related ? 45 : title.includes(key) ? 24 : jd.includes(key) ? 12 : 0));
  }
  // 长短语与独立技能优先。同一个短词在多个位置出现只算一次。
  const occupation = mainTitle.replace(/(?:日常)?(?:实习生|培训生|助理|专员|工程师|管培生|岗位|岗)$/, '');
  const prominent = occupation.length >= 2 && terms.slice(0, 6).some(t => normalize(t) === occupation);
  if (prominent && roles.length && !preference) intent = Math.max(intent, 48);
  const hits = terms.filter(term => includes(job.title, term) || includes(job.text, term));
  const evidence = hits.reduce((sum, term) => sum + (includes(job.title, term) ? 2 : 1) *
    (term.length >= 4 ? 1.5 : 1), 0);
  const ability = Math.round((roles.length ? 30 : 88) * (1 - Math.exp(-evidence / (roles.length ? 7 : 8))));
  if (!intent && !ability) return 0;
  const intern = /实习|intern/i.test(preference || roles[0] || '');
  const internship = /实习|intern/i.test(title) || /日常实习/.test(jd);
  const bonus = (intern && internship ? 4 : 0) + (job.company && preference.includes(job.company) ? 1 : 0);
  const years: string[] = (title + jd).match(/20\d\d(?=届)/g) ?? [];
  const excluded = (year && years.length && !years.includes(year) && !jd.includes(year) && !jd.includes('全体在校生')) ||
    (degree === '本科' && /(?:硕士及以上|研究生及以上|博士学历|硕士研究生及以上)(?!优先)/.test(jd)) ||
    (intern && /[2-9一二三四五]年(?:以上|及以上)?(?:相关)?(?:工作|开发)经验/.test(jd));
  const score = Math.round(intent + ability + bonus);
  return Math.min(excluded ? 25 : intern && !internship ? 58 : 100, score);
}

/**
 * 阶段二：计算单条岗位的规则粗排初筛分
 * Score_coarse = 0.35 * S_keyword + 0.30 * S_city + 0.20 * S_freshness + 0.15 * S_category
 */
export function computeCoarseScore(
  job: Job,
  context: CoarseRankingContext,
  now = Date.now(),
): CoarseScoreBreakdown {
  // 1. S_keyword (0 ~ 100)
  const keywordsSet = new Set<string>();
  if (Array.isArray(context.criteria?.keywords)) {
    for (const kw of context.criteria.keywords) {
      if (typeof kw === 'string' && kw.trim()) keywordsSet.add(kw.trim().toLowerCase());
    }
  }
  if (context.preference?.promptText) {
    for (const kw of extractKeywords(context.preference.promptText)) keywordsSet.add(kw);
  }
  if (context.resume?.content) {
    const profile = context.profile ?? buildSearchProfile(context);
    for (const kw of [...profile.roles, ...profile.terms]) keywordsSet.add(kw.toLowerCase());
  }

  const keywords = Array.from(keywordsSet).slice(0, 10);
  let keywordScore = 50;
  if (keywords.length > 0) {
    let totalScore = 0;
    const titleLower = job.title.toLowerCase();
    const textLower = job.text.toLowerCase();
    for (const kw of keywords) {
      if (titleLower.includes(kw)) {
        totalScore += 100; // 标题匹配享受高分权重
      } else if (textLower.includes(kw)) {
        totalScore += 60;  // 正文匹配享受中等权重
      }
    }
    keywordScore = Math.min(100, Math.round(totalScore / keywords.length));
  }

  // 2. S_city (0 ~ 100)
  const targetCities = new Set<string>();
  if (typeof context.criteria?.preferredCity === 'string') {
    targetCities.add(context.criteria.preferredCity.trim());
  }
  if (typeof context.criteria?.city === 'string') {
    targetCities.add(context.criteria.city.trim());
  }
  if (context.preference?.promptText) {
    for (const city of extractCities(context.preference.promptText)) targetCities.add(city);
  }

  let cityScore = 80; // 缺省默认适中分
  if (targetCities.size > 0) {
    const jobLocations = job.locations ?? [];
    const isRemote = jobLocations.some((loc) => loc.includes('远程') || loc.includes('全国'));
    const isMatched = Array.from(targetCities).some((target) =>
      jobLocations.some((loc) => loc.includes(target)),
    );
    cityScore = isMatched || isRemote ? 100 : 0;
  }

  // 3. S_freshness (0 ~ 100): 100 * exp(-0.05 * days)
  const dateStr = job.updatedAt || job.createdAt;
  const parsedTime = Date.parse(dateStr);
  let freshnessScore = 100;
  if (!Number.isNaN(parsedTime)) {
    const days = Math.max(0, (now - parsedTime) / (1000 * 86400));
    freshnessScore = Math.round(100 * Math.exp(-0.05 * days) * 100) / 100;
  }

  // 4. S_category (0 ~ 100)
  const targetRole =
    context.criteria?.category ||
    context.targetRole ||
    (context.profile ?? buildSearchProfile(context)).roles[0];

  let categoryScore = 80;
  if (targetRole) {
    const roleLower = targetRole.toLowerCase();
    const titleLower = job.title.toLowerCase();
    const categoryLower = job.categories?.join(' ').toLowerCase() ?? '';
    const textLower = job.text.toLowerCase();

    if (titleLower.includes(roleLower) || categoryLower.includes(roleLower)) {
      categoryScore = 100;
    } else if (textLower.includes(roleLower)) {
      categoryScore = 60;
    } else {
      categoryScore = 20;
    }
  }

  // 综合粗排分
  const composite =
    0.35 * keywordScore +
    0.30 * cityScore +
    0.20 * freshnessScore +
    0.15 * categoryScore;

  return {
    score: Math.round(composite * 100) / 100,
    keywordScore,
    cityScore,
    freshnessScore,
    categoryScore,
  };
}

/**
 * 阶段二：规则粗排优选并截断至 Top N（默认 Top 30）
 */
export function rankCoarseCandidates(
  jobs: Job[],
  context: CoarseRankingContext,
  maxCandidates = 30,
  now = Date.now(),
): Job[] {
  const scored = jobs.map((job) => ({
    job,
    breakdown: computeCoarseScore(job, context, now),
  }));

  scored.sort((a, b) => {
    if (b.breakdown.score !== a.breakdown.score) {
      return b.breakdown.score - a.breakdown.score;
    }
    // 平分时按时效倒序与 ID 稳定排序
    const timeA = Date.parse(a.job.updatedAt || a.job.createdAt);
    const timeB = Date.parse(b.job.updatedAt || b.job.createdAt);
    if (timeB !== timeA) return timeB - timeA;
    return a.job.id.localeCompare(b.job.id);
  });

  return scored.slice(0, maxCandidates).map((item) => item.job);
}
