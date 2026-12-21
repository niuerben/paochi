import { createHash } from 'node:crypto';
import { interviewCampaignSchema, type InterviewCampaign, type InterviewHeatmapRow, type InterviewQuestion } from '@paochi/contracts';
import { extractCoreJobTitle, scrapers, type InterviewPost } from '../../infrastructure/src/interview-scrapers.js';
import type { SqliteStore } from '../../infrastructure/src/store.js';
import { CodexAppServerBridge } from '../../infrastructure/src/codex-app-server.js';

type InterviewInput = { company: string; jobTitle: string; sources?: string[]; forceRefresh?: boolean; runtimeType?: string; modelSlug?: string; reasoningEffort?: string };
const blockedJobTerms = /CSS|Express|React|Vue|前端|嵌入式|RTOS|硬件测试|无人机|新闻|招聘广告/i;
const dynamicJobRules: Array<[RegExp, string, string[]]> = [
  [/总账/, 'general_accounting', ['总账', '财务', '会计', '核算']],
  [/跨境财务|海外财务/, 'cross_border_finance', ['跨境财务', '海外财务', '外汇', '结算']],
  [/财务|财资|会计|出纳|成本/, 'finance', ['财务', '会计', '财资', '资金']],
  [/测试开发|测开/, 'qa_dev', ['测试开发', '测开', '自动化测试']],
  [/大数据开发|数据开发/, 'data_engineering', ['大数据', '数据开发', '数仓', '数据平台']],
  [/增长策略运营|增长运营/, 'operations', ['增长运营', '策略运营', '用户增长']],
  [/策略运营/, 'operations', ['策略运营', '运营']],
  [/(?:HR|hr|人力|招聘)/, 'hr_recruiting', ['HR', '招聘', '人力']],
  [/后端开发|后端|服务端/, 'backend', ['后端', '服务端', 'Java', 'Go']],
  [/Agent|智能体/, 'agent', ['Agent', '智能体', 'RAG', 'MCP']],
  [/大模型|LLM|Infra/i, 'llm_infra', ['大模型', 'LLM', '推理', 'Infra']],
  [/架构/, 'architect', ['架构', '系统设计']],
  [/算法|推荐|机器学习/, 'algorithm', ['算法', '推荐', '机器学习']],
  [/前端/, 'frontend', ['前端', 'React', 'Vue']],
  [/产品/, 'product', ['产品', '需求分析']],
];
function inferJobTags(jobTitle: string): string[] {
  const value = extractCoreJobTitle(jobTitle).toLowerCase();
  const tags: string[] = [];
  for (const [pattern, tag] of dynamicJobRules) if (pattern.test(value)) tags.push(tag);
  if (/ai应用|人工智能应用/.test(value)) tags.push('ai_application');
  return tags.length ? tags : [value.replace(/实习生|实习|校招|社招/g, '').trim().replace(/\s+/g, '_') || 'unclassified'];
}
function hasInterviewContext(post: InterviewPost): boolean { return /面经|面试|一面|二面|三面|笔试|面试官|考察|手撕|HR/i.test(`${post.title}\n${post.content.slice(0, 1200)}`); }
const COMPANY_SHORT_ALIASES: Record<string, string[]> = {
  字节跳动: ['字节跳动', '字节', 'ByteDance'],
  阿里巴巴: ['阿里巴巴', '阿里', '淘天', '阿里云'],
  腾讯: ['腾讯', '鹅厂', 'Tencent'],
  影石: ['影石', '影石创新', 'Insta360', '影石360'],
  影石创新: ['影石创新', '影石', 'Insta360', '影石360'],
  美团: ['美团'],
  快手: ['快手'],
  小红书: ['小红书'],
  百度: ['百度'],
  京东: ['京东'],
  华为: ['华为'],
  拼多多: ['拼多多', 'PDD'],
  网易: ['网易'],
  小米: ['小米'],
  蚂蚁: ['蚂蚁', '蚂蚁集团'],
};

const TAG_KEYWORDS: Record<string, RegExp> = {
  finance: /财务|会计|总账|出纳|审计|财资|税务|预算|管报|业财|核算|成本|资金/,
  cross_border_finance: /跨境财务|海外财务|外汇|跨境结算|财务|会计|税务/,
  general_accounting: /总账|核算|凭证|月结|财务|会计|报表/,
  agent: /agent|智能体|langgraph|mcp|tool\s*call|多智能体|rag/i,
  ai_application: /ai应用|大模型应用|llm|rag|prompt|agent|人工智能应用/i,
  llm_infra: /大模型|infra|推理加速|vllm|tensorrt|cuda|分布式训练/i,
  backend: /后端|服务端|java|go|golang|c\+\+|mysql|redis|jvm|微服务|分布式/i,
  frontend: /前端|react|vue|typescript|javascript|css|浏览器|webpack|vite/i,
  data_engineering: /大数据|数据开发|数仓|数据平台|hive|spark|flink/i,
  qa_dev: /测试开发|测开|自动化测试|测试工程|质量保障/i,
  architect: /架构|系统设计|高并发|分布式/i,
  operations: /运营|增长|策略|用户增长/i,
  hr_recruiting: /hr|招聘|人力|人才/i,
  product: /产品|需求|用户研究/i,
  algorithm: /算法|推荐|机器学习|深度学习|模型/i,
};

type CompanyJobTag = { jobTag: string; displayName: string; aliases: string[]; keywords: string[]; evidenceCount: number };
const normalizeJobText = (value: string) => value.toLowerCase().replace(/[\s_\-—–]+/g, '').trim();

function deterministicCompanyJobTag(rawJobTitle: string): { jobTag: string; displayName: string; keywords: string[] } {
  const core = extractCoreJobTitle(rawJobTitle);
  const rule = dynamicJobRules.find(([pattern]) => pattern.test(core));
  if (rule) return { jobTag: rule[1], displayName: core, keywords: Array.from(new Set([core, ...rule[2]])) };
  const clean = core.replace(/工程师|专员|经理|实习生|实习/g, '').trim().toLowerCase();
  const jobTag = clean.replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'unclassified';
  return { jobTag, displayName: core, keywords: [core] };
}

async function tryCodexJobTagResolution(company: string, rawJobTitle: string, existing: CompanyJobTag[], input: Pick<InterviewInput, 'runtimeType' | 'modelSlug' | 'reasoningEffort'>): Promise<{ jobTags: string[]; displayName: string; keywords: string[] } | undefined> {
  if (input.runtimeType !== 'codex') return undefined;
  const bridge = new CodexAppServerBridge();
  let threadId: string | undefined;
  try {
    await bridge.connect(process.cwd());
    const started = await bridge.request('thread/start', { cwd: process.cwd(), model: input.modelSlug ?? 'gpt-6.3-astra', approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true }, 12_000);
    threadId = started?.thread?.id ?? started?.id;
    if (!threadId) return undefined;
    const prompt = `只做公司作用域岗位归类。公司=${company}，原始岗位=${rawJobTitle}。已有标签=${JSON.stringify(existing)}。返回严格 JSON {"action":"merge"|"create","jobTags":["短标签"],"displayName":"短名称","keywords":["岗位关键词"]}。只能依据岗位名称，不要把城市、部门、技术栈、产品名、实习生或级别建成标签。`;
    let streamed = '';
    let completed = '';
    const done = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('job tag resolution timeout')), 12_000);
      bridge.onEvent = (method, params) => {
        const p = (params ?? {}) as Record<string, any>;
        if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') streamed += p.delta;
        if (method === 'item/completed' && p.item?.type === 'agentMessage' && typeof p.item.text === 'string') completed = p.item.text;
        if (method === 'turn/completed') { clearTimeout(timer); resolve(completed || streamed); }
        if (method === 'error') { clearTimeout(timer); reject(new Error(String(p.message ?? 'codex job tag error'))); }
      };
    });
    await bridge.request('turn/start', { threadId, model: input.modelSlug ?? 'gpt-6.3-astra', effort: input.reasoningEffort ?? 'low', input: [{ type: 'text', text: prompt }] }, 12_000);
    const match = (await done).match(/\{[\s\S]*\}/)?.[0];
    if (!match) return undefined;
    const parsed = JSON.parse(match) as { jobTags?: unknown; displayName?: unknown; keywords?: unknown };
    const jobTags = Array.isArray(parsed.jobTags) ? parsed.jobTags.map(String).filter(tag => /^[a-z][a-z0-9_]{1,31}$/.test(tag)) : [];
    const keywords = Array.isArray(parsed.keywords) ? parsed.keywords.map(String).filter(keyword => keyword.length >= 2 && keyword.length <= 30) : [];
    return jobTags.length ? { jobTags, displayName: String(parsed.displayName ?? rawJobTitle).slice(0, 40), keywords: Array.from(new Set(keywords)) } : undefined;
  } catch {
    return undefined;
  } finally {
    await bridge.release(threadId).catch(() => {});
  }
}

export async function resolveCompanyJobTags(store: Pick<SqliteStore, 'listCompanyJobTags' | 'upsertCompanyJobTag'>, companyId: string, company: string, rawJobTitle: string, input: Pick<InterviewInput, 'runtimeType' | 'modelSlug' | 'reasoningEffort'>) {
  const existing = store.listCompanyJobTags(companyId) as CompanyJobTag[];
  const rawNormalized = normalizeJobText(rawJobTitle);
  const matched = existing.find(entry => [entry.jobTag, entry.displayName, ...entry.aliases].some(value => normalizeJobText(value) === rawNormalized));
  if (matched) return { jobTags: [matched.jobTag], dynamicKeywords: matched.keywords, displayName: matched.displayName, fromCache: true };
  const deterministic = deterministicCompanyJobTag(rawJobTitle);
  const resolved = await tryCodexJobTagResolution(company, rawJobTitle, existing, input) ?? { jobTags: [deterministic.jobTag], displayName: deterministic.displayName, keywords: deterministic.keywords };
  store.upsertCompanyJobTag(companyId, { jobTag: resolved.jobTags[0]!, displayName: resolved.displayName, rawJobTitle, keywords: resolved.keywords, evidenceDelta: 0 });
  return { jobTags: resolved.jobTags, dynamicKeywords: resolved.keywords, displayName: resolved.displayName, fromCache: false };
}

function companyAliasesFor(company: string): string[] {
  const base = company.trim();
  const mapped = COMPANY_SHORT_ALIASES[base] ?? [];
  const pieces = base.split(/[·|,，\s()（）]+/).filter(item => item.length >= 2);
  const short = base.replace(/(科技|信息|网络|有限|责任|股份|集团|公司|创新)+$/g, '').trim();
  return Array.from(new Set([base, ...mapped, ...pieces, ...(short.length >= 2 ? [short] : [])]));
}

function passesCompanyGate(post: InterviewPost, company: string): boolean {
  const aliases = companyAliasesFor(company);
  const titleLower = post.title.toLowerCase();
  if (aliases.some(alias => titleLower.includes(alias.toLowerCase()))) return true;
  if (post.title && post.title !== '未命名面经') return false;
  const head = post.content.slice(0, 260).toLowerCase();
  return aliases.some(alias => head.includes(alias.toLowerCase()));
}

export function passesJobGate(post: InterviewPost, jobTitle: string, jobTags: string[], dynamicKeywords: string[] = []): boolean {
  const isFinanceRole = jobTags.some(tag => ['finance', 'cross_border_finance', 'general_accounting'].includes(tag));
  const isQaRole = jobTags.includes('qa_dev');
  const head = `${post.title}\n${post.content.slice(0, 1600)}`;
  const gateHead = `${post.title}\n${post.content.slice(0, 600)}`;
  if (isFinanceRole && blockedJobTerms.test(head)) return false;
  if (isQaRole && /前端|CSS|Express|React|Vue|无人机|招聘广告/i.test(head)) return false;
  if (!isFinanceRole && blockedJobTerms.test(post.title)) return false;
  if (jobTags.includes('backend') && /客户端开发|前端开发|测试开发|HR招聘|增长运营|产品运营/i.test(gateHead)) return false;
  if (jobTags.includes('data_engineering') && (!/大数据|数据开发|数仓|数据平台/i.test(post.title) || !/大数据|数据开发|数仓|数据平台|hive|spark|flink/i.test(gateHead))) return false;
  if (jobTags.includes('operations') && (!/运营|增长|策略/i.test(post.title) || !/运营|增长|策略|用户/i.test(gateHead))) return false;
  if (jobTags.includes('hr_recruiting') && (!/HR|人力|招聘|人才/i.test(post.title) || /Java|Spring|JVM|Redis|客户端开发/i.test(post.title))) return false;
  if (isQaRole && (!/测试|质量|自动化|测开/i.test(post.title) || !/测试|质量|自动化|测开/i.test(gateHead))) return false;
  if (jobTags.some(tag => TAG_KEYWORDS[tag]?.test(gateHead))) return true;
  const coreJobTitle = extractCoreJobTitle(jobTitle);
  const terms = [coreJobTitle, jobTitle, ...dynamicKeywords, ...jobTags.flatMap(tag => tag.split('_'))].filter(term => term.length >= 2);
  return terms.some(term => gateHead.toLowerCase().includes(term.toLowerCase()));
}
const roundPattern: Array<[InterviewQuestion['round'], RegExp]> = [['written', /笔试|笔试题|在线测评/i], ['round2', /二面|第二轮|技术二/i], ['hr', /hr面|HR面|人事|综合面/i], ['round1', /一面|第一轮|技术面/i]];

function detectRound(text: string): InterviewQuestion['round'] { return roundPattern.find(([, pattern]) => pattern.test(text))?.[0] ?? 'round1'; }
function classifyQuestion(question: string): string {
  if (/财务|会计|总账|月结|管报|预算|核算|税务|审计|财资|业财|资金|财务数据|财务视角/.test(question)) return '财务实务';
  if (/算法|二叉树|链表|排序|动态规划|手写代码|编程/.test(question)) return '算法手撕';
  if (/设计|架构|高并发|分布式|缓存|消息队列/.test(question)) return '系统设计';
  if (/项目|简历|源码|业务|实现|案例|经历|挑战/.test(question)) return '项目深挖';
  if (/数据库|MySQL|Redis|JVM|线程|锁|TCP|HTTP|Spring|Java|操作系统/.test(question)) return '基础八股';
  if (/笔试|在线测评|SQL/.test(question)) return '笔试编程';
  return '综合素养';
}
function answerOutline(category: string): string {
  if (category === '财务实务') return '结合会计准则、核算口径与业务场景分步作答，强调合规边界与数据驱动业务决策的案例。';
  return category === '算法手撕' ? '先说明算法思路，再给出边界条件、复杂度和可运行实现。' : category === '系统设计' ? '从目标、容量、数据模型、核心链路、故障处理和扩展性逐层回答。' : category === '项目深挖' ? '按背景、职责、关键决策、结果和复盘说明，准备可追问的技术细节。' : '先给结论，再结合原理、使用场景、优缺点和项目中的实际取舍。';
}

function extractQuestionCandidates(section: string): string[] {
  const candidates = new Set<string>();
  const questionPattern = /(?:(?:^|[\s。！？；;\n])(?:\d+[.、)]|问题|题目|考察|问了|手写|实现|设计|细说|请分享|请描述|请举|谈谈|描述一次|你认为|你如何|你对|有没有|为什么|如何|区别|有哪些|给定)\s*[:：]?\s*([^。！？；;\n?？]{8,180}[?？]?))/gi;
  for (const match of section.matchAll(questionPattern)) {
    const question = (match[1] ?? match[0]).trim().replace(/^[-*#•·\s]+/, '').replace(/\*+/g, '');
    if (question.length >= 8 && question.length <= 180) candidates.add(question);
  }
  for (const line of section.split(/\r?\n/)) {
    const question = line.trim().replace(/^[-*#•·\s]+/, '').replace(/^\d+[.、)]\s*/, '').replace(/\*+/g, '').trim();
    if (question.length < 8 || question.length > 180 || isJunkQuestion(question)) continue;
    if (/[?？]$/.test(question) || /^(请|如何|为什么|区别|有哪些|谈谈|描述|介绍|说说|解释|实现|设计|考察|问了)/.test(question)) candidates.add(question);
  }
  return [...candidates];
}

export function buildInterviewCampaignFromPosts(posts: InterviewPost[], company: string, jobTitle: string): InterviewCampaign {
  const jobTags = inferJobTags(jobTitle);
  const questions: InterviewQuestion[] = [];
  const heat = new Map<string, { written: number; round1: number; round2: number; hr: number }>();
  for (const post of posts) {
    const sections = post.content.split(/(?=(?:一面|二面|三面|HR面|笔试)\s*)/i).filter(Boolean);
    for (const section of sections) {
      const postRound = detectRound(`${post.title} ${section}`);
      for (const question of extractQuestionCandidates(section)) {
      if (question.length < 8 || /点赞|关注|抽奖|广告|欢迎加入/.test(question) || isJunkQuestion(question)) continue;
      const category = classifyQuestion(question);
      const existing = questions.find(item => item.question.toLowerCase() === question.toLowerCase());
      if (existing) { existing.frequency += 1; if (!existing.sources.includes(post.sourceUrl)) existing.sources.push(post.sourceUrl); }
      else questions.push({ id: createHash('sha1').update(`${company}:${jobTitle}:${question}`).digest('hex'), company, jobTitle, round: postRound, category, question, answerOutline: post.source === 'zcmima' ? '公开题目目录仅提供题干，参考方向：结合岗位实务、会计准则和具体业务场景分步作答。' : answerOutline(category), frequency: 1, sources: [post.sourceUrl], mastery: 'unprepared', jobTags, primaryJobTag: jobTags[0], evidenceSpan: question, provenance: post.source === 'zcmima' ? 'curated' : 'first_hand', relevanceStatus: 'accepted' });
      const count = heat.get(category) ?? { written: 0, round1: 0, round2: 0, hr: 0 };
      count[postRound] += 1;
      heat.set(category, count);
      }
    }
  }
  const heatmap: InterviewHeatmapRow[] = [...heat.entries()].map(([topic, counts]) => ({ topic, counts }));
  return interviewCampaignSchema.parse({ company, jobTitle, jobTags, primaryJobTag: jobTags[0], writtenTestSummary: posts.some(post => /笔试|测评/.test(post.content)) ? '抓取内容明确提到笔试或在线测评。' : '抓取内容未明确说明笔试形式。', writtenTestPassHint: '优先准备抓取文本中频次最高的真题与核心考点。', roundHints: { written: '笔试编程与基础题', round1: '专业基础与项目追问', round2: '业务深挖与综合场景', hr: '动机、沟通与综合素养' }, heatmap, questions, syncedAt: new Date().toISOString() });
}

async function tryCodexExtraction(posts: InterviewPost[], company: string, jobTitle: string, input: InterviewInput): Promise<InterviewCampaign | undefined> {
  const bridge = new CodexAppServerBridge();
  let threadId: string | undefined;
  try {
    await bridge.connect(process.cwd());
    const started = await bridge.request('thread/start', { cwd: process.cwd(), model: input.modelSlug ?? 'gpt-6.3-astra', approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true });
    threadId = started?.thread?.id ?? started?.id;
    if (!threadId) return undefined;
    const sourceText = posts.slice(0, 10).map((post, index) => `--- POST ${index + 1} ${post.sourceUrl} ---\n${post.title}\n${post.content.slice(0, 2500)}`).join('\n');
    const prompt = `你是面经结构化抽取器。公司=${company}，目标岗位=${jobTitle}。只从下面真实帖子抽取面试题，严禁编造。返回严格 JSON（不要 Markdown 代码块），包含 writtenTestSummary、writtenTestPassHint、roundHints（含 written/round1/round2/hr）、heatmap（每项含 topic 和 counts:{written,round1,round2,hr}）、questions（每项含 id、company、jobTitle、question、category、round、answerOutline、frequency、sources、evidenceSpan、jobTags）。evidenceSpan 必须是原帖中逐字存在的子串。过滤学历要求、任职要求、目录、广告和新闻。\n${sourceText}`;

    let streamed = '';
    let completedText = '';
    const done = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('codex extraction timeout')), 60000);
      bridge.onEvent = (method, params) => {
        const p = (params ?? {}) as Record<string, any>;
        if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
          streamed += p.delta;
        } else if (method === 'item/completed' && p.item?.type === 'agentMessage' && typeof p.item.text === 'string') {
          completedText = p.item.text;
        } else if (method === 'turn/completed') {
          clearTimeout(timer);
          resolve(completedText || streamed);
        } else if (method === 'error') {
          clearTimeout(timer);
          reject(new Error(String(p.message ?? 'codex extraction error')));
        }
      };
    });

    await bridge.request('turn/start', { threadId, model: input.modelSlug ?? 'gpt-6.3-astra', effort: input.reasoningEffort ?? 'low', input: [{ type: 'text', text: prompt }] }, 30000);
    const rawReply = await done;
    const jsonMatch = rawReply.match(/\{[\s\S]*\}/)?.[0];
    if (!jsonMatch) return undefined;
    const parsed = JSON.parse(jsonMatch);
    const jobTags = inferJobTags(jobTitle);
    const normalizedQuestions = Array.isArray(parsed.questions)
      ? parsed.questions.map((q: any) => ({
          id: q.id || createHash('sha1').update(`${company}:${jobTitle}:${q.question ?? ''}`).digest('hex'),
          company,
          jobTitle,
          round: ['written', 'round1', 'round2', 'hr'].includes(q.round) ? q.round : 'round1',
          category: q.category || classifyQuestion(String(q.question ?? '')),
          question: String(q.question ?? '').trim(),
          answerOutline: String(q.answerOutline ?? '').trim() || answerOutline(q.category || '综合素养'),
          frequency: Number.isFinite(Number(q.frequency)) && Number(q.frequency) >= 1 ? Math.round(Number(q.frequency)) : 1,
          sources: Array.isArray(q.sources) && q.sources.length ? q.sources.map(String) : [posts[0]!.sourceUrl],
          mastery: 'unprepared' as const,
          jobTags: Array.isArray(q.jobTags) && q.jobTags.length ? q.jobTags.map(String) : jobTags,
          primaryJobTag: (Array.isArray(q.jobTags) && q.jobTags[0]) ? String(q.jobTags[0]) : jobTags[0],
          evidenceSpan: String(q.evidenceSpan ?? '').trim(),
          provenance: posts.some(post => post.source === 'zcmima') ? 'curated' as const : 'first_hand' as const,
          relevanceStatus: 'accepted' as const,
        }))
      : [];
    const candidate = interviewCampaignSchema.parse({
      ...parsed,
      company,
      jobTitle,
      jobTags,
      primaryJobTag: jobTags[0],
      questions: normalizedQuestions,
      syncedAt: new Date().toISOString(),
    });
    const sourceContent = posts.map(post => `${post.title}\n${post.content}`).join('\n');
    candidate.questions = candidate.questions.filter(question => question.evidenceSpan && sourceContent.includes(question.evidenceSpan) && !isJunkQuestion(question.question));
    return candidate.questions.length > 0 ? candidate : undefined;
  } catch { return undefined; }
  finally { await bridge.release(threadId).catch(() => {}); }
}

function isJunkQuestion(question: string): boolean {
  return /本科及以上学历|熟悉 Office|任职要求|岗位职责|目录|招聘|无人机新闻|欢迎加入|面经合集|面经汇总|收集的.+面经|附.+原帖链接|共\s*\d+\s*场|\d+\s*位作者/.test(question);
}

export async function fetchAndBuildInterviewCampaign(store: SqliteStore, userId: string, input: InterviewInput) {
  const companyId = store.resolveInterviewCompanyId(input.company);
  const resolved = await resolveCompanyJobTags(store, companyId, input.company, input.jobTitle, input);
  const requestedTags = resolved.jobTags.length ? resolved.jobTags : inferJobTags(input.jobTitle);
  const cached = store.getInterviewCampaign(userId, input.company, input.jobTitle, requestedTags);
  if (!input.forceRefresh && cached?.questions.length) {
    return { campaign: cached, postsImported: 0, sourceStats: { sql_cache: { fetched: 0, accepted: cached.questions.length } } };
  }
  const defaultSources = requestedTags.some(tag => ['finance', 'cross_border_finance'].includes(tag)) ? ['nowcoder', 'zcmima'] : ['juejin', 'github', 'nowcoder', 'zcmima'];
  const names = (input.sources?.length ? input.sources : defaultSources) as Array<keyof typeof scrapers>;
  const sourceStats: Record<string, { fetched: number; accepted?: number; error?: string }> = {};
  const batches = await Promise.all(names.map(async source => {
    try { const posts = await scrapers[source](input.company, input.jobTitle); sourceStats[source] = { fetched: posts.length }; return posts; }
    catch (error) { sourceStats[source] = { fetched: 0, error: error instanceof Error ? error.message : String(error) }; return [] as InterviewPost[]; }
  }));
  const unique = new Map<string, InterviewPost>();
  for (const post of batches.flat()) if (post.content.length >= 80 && !unique.has(post.sourceUrl) && ![...unique.values()].some(item => item.contentHash === post.contentHash)) unique.set(post.sourceUrl, post);
  const posts = [...unique.values()].filter(post => passesCompanyGate(post, input.company) && hasInterviewContext(post) && passesJobGate(post, input.jobTitle, requestedTags, resolved.dynamicKeywords));
  for (const source of names) sourceStats[source] = { ...(sourceStats[source] ?? { fetched: 0 }), accepted: posts.filter(post => post.source === source).length };
  if (!posts.length) {
    const empty = interviewCampaignSchema.parse({ company: input.company, jobTitle: input.jobTitle, companyId, jobTags: requestedTags, primaryJobTag: requestedTags[0], questions: [], heatmap: [], roundHints: { written: '', round1: '', round2: '', hr: '' }, syncedAt: new Date().toISOString() });
    return { campaign: empty, postsImported: 0, sourceStats };
  }
  const deterministic = buildInterviewCampaignFromPosts(posts, input.company, input.jobTitle);
  const campaign = deterministic.questions.length >= 3
    ? deterministic
    : (input.runtimeType === 'codex' ? await tryCodexExtraction(posts, input.company, input.jobTitle, input) : undefined) ?? deterministic;
  campaign.companyId = companyId;
  return { campaign: store.upsertInterviewCampaign(userId, campaign, posts), postsImported: posts.length, sourceStats };
}
