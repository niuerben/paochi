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

export interface CoarseRankingContext {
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
const COMMON_ROLES = ['前端', '后端', '全栈', '算法', '客户端', 'Android', 'iOS', '测试', '运维', '产品', '设计', '数据', '架构'];
const KNOWN_TECH_KEYWORDS = [
  'react', 'vue', 'angular', 'typescript', 'javascript', 'node', 'nodejs',
  'webpack', 'vite', 'nextjs', 'java', 'spring', 'python', 'go', 'golang',
  'rust', 'docker', 'kubernetes', 'k8s', 'mysql', 'redis', '前端', '后端', '全栈', '算法',
];

function extractCities(text?: string): string[] {
  if (!text) return [];
  return COMMON_CITIES.filter((city) => text.includes(city));
}

function extractRoles(text?: string): string[] {
  if (!text) return [];
  return COMMON_ROLES.filter((role) => text.toLowerCase().includes(role.toLowerCase()));
}

function extractKeywords(text?: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  const lower = text.toLowerCase();

  // 1. 匹配已知高频技术与岗位关键词
  for (const kw of KNOWN_TECH_KEYWORDS) {
    if (lower.includes(kw.toLowerCase())) {
      found.add(kw.toLowerCase());
    }
  }

  // 2. 匹配英文单词标识符
  const englishMatches = text.match(/[a-zA-Z0-9#+.]+/g) ?? [];
  for (const m of englishMatches) {
    if (m.length >= 2 && !COMMON_CITIES.includes(m)) {
      found.add(m.toLowerCase());
    }
  }

  return Array.from(found);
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
    preference = await prefStore.getLatestPreference();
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
    resume = await resStore.getLatestResume();
  }

  if (resume?.content && candidateMap.size < 200) {
    const resumeSkills = extractKeywords(resume.content);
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
    for (const kw of extractKeywords(context.resume.content)) keywordsSet.add(kw);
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
    (context.preference?.promptText ? extractRoles(context.preference.promptText)[0] : undefined);

  let categoryScore = 80;
  if (targetRole) {
    const roleLower = targetRole.toLowerCase();
    const titleLower = job.title.toLowerCase();
    const categoryLower = job.category?.toLowerCase() ?? '';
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
