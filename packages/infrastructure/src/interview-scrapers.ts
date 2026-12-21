import { createHash, randomUUID } from 'node:crypto';

export type InterviewPost = { id: string; source: string; sourceUrl: string; title: string; content: string; contentHash: string; fetchedAt: string };
const headers = { 'User-Agent': 'paochi-interview-research/1.0 (low frequency)', Accept: 'application/json' };

export function extractCoreJobTitle(jobTitle: string): string {
  const raw = jobTitle.replace(/[（(][^）)]*[）)]/g, ' ').replace(/[_|｜]+/g, ' ').replace(/\s+/g, ' ').trim();
  const rules: Array<[RegExp, string]> = [
    [/总账/, '总账'],
    [/跨境财务|海外财务/, '跨境财务'],
    [/财务|财资|会计|成本会计|出纳/, '财务'],
    [/测试开发|测开/, '测试开发'],
    [/大数据开发|数据开发/, '大数据开发'],
    [/增长策略运营|增长运营/, '增长运营'],
    [/策略运营/, '策略运营'],
    [/(?:HR|hr|人力|招聘)/, 'HR招聘'],
    [/后端开发|后端|服务端/, '后端开发'],
    [/Agent|智能体/, 'Agent开发'],
    [/大模型|LLM|infra/i, '大模型Infra'],
    [/架构/, '架构师'],
    [/算法|推荐|机器学习/, '算法'],
    [/前端/, '前端开发'],
    [/产品/, '产品'],
    [/运营/, '运营'],
  ];
  for (const [pattern, value] of rules) if (pattern.test(raw)) return value;
  return raw.replace(/实习生|实习|校招|社招/g, '').replace(/[-—–].*$/, '').trim().slice(0, 40) || '综合岗位';
}

async function requestJson(url: string, init: RequestInit = {}, timeoutMs = 15000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

function makePost(source: string, sourceUrl: string, title: string, content: string): InterviewPost {
  const clean = content.replace(/<[^>]+>/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  return { id: randomUUID(), source, sourceUrl, title: title.trim() || '未命名面经', content: clean, contentHash: createHash('sha256').update(clean).digest('hex'), fetchedAt: new Date().toISOString() };
}

export function cleanZcmimaArticle(html: string): string {
  const article = html.match(/<div class="article-text intro-box">([\s\S]*?)<\/div>/i)?.[1] ?? html;
  return article
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<(?:nav|header|footer|aside)[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside)>/gi, '')
    .replace(/<div[^>]+(?:navbar|footer|related|recommend|login|register|comment|download)[^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

async function requestText(url: string, timeoutMs = 15000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { ...headers, Accept: 'text/html,application/xhtml+xml' }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally { clearTimeout(timer); }
}

export async function scrapeZcmima(company: string, jobTitle: string): Promise<InterviewPost[]> {
  const coreJobTitle = extractCoreJobTitle(jobTitle);
  const roleTerms = Array.from(new Set([
    coreJobTitle,
    /总账/.test(coreJobTitle) ? '总账' : '',
    /财务|会计|成本/.test(coreJobTitle) ? '财务' : '',
    /会计|财务|总账/.test(coreJobTitle) ? '会计' : '',
    company,
  ].filter(Boolean)));
  const queries = Array.from(new Set([`${company} ${coreJobTitle}`, ...roleTerms.map(term => `${company} ${term}`), company]));
  const discovered = new Map<string, { title: string; score: number }>();
  for (const query of queries) {
    const html = await requestText(`https://mianti.zcmima.cn/s.html?q=${encodeURIComponent(query)}`);
    for (const match of html.matchAll(/<a[^>]+href=["']([^"']*\/qiyemianjing\/\d+\.html)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const sourceUrl = new URL(match[1], 'https://mianti.zcmima.cn').href;
      const title = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const text = `${title} ${query}`;
      const score = (text.includes(company) ? 8 : 0) + (text.includes('总账') ? 6 : 0) + (text.includes('财务') ? 5 : 0) + (text.includes('会计') ? 4 : 0) + (text.includes('成本') ? 3 : 0);
      const previous = discovered.get(sourceUrl);
      if (!previous || score > previous.score) discovered.set(sourceUrl, { title, score });
    }
  }
  const selected = [...discovered.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 4);
  const posts: InterviewPost[] = [];
  for (const [sourceUrl, item] of selected) {
    const html = await requestText(sourceUrl);
    const content = cleanZcmimaArticle(html);
    if (content.length >= 80) posts.push(makePost('zcmima', sourceUrl, item.title, content));
  }
  return posts;
}

export async function scrapeJuejin(company: string, jobTitle: string): Promise<InterviewPost[]> {
  const search = await requestJson('https://api.juejin.cn/search_api/v1/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key_word: `${company} ${extractCoreJobTitle(jobTitle)} 面经`, id_type: 2, limit: 10, cursor: '0', search_type: 0, sort_type: 0 }) });
  const results = Array.isArray(search.data) ? search.data : [];
  const posts = await Promise.all(results.map(async (item: any) => {
    const info = item?.result_model?.article_info ?? item?.article_info;
    if (!info?.article_id) return null;
    let content = info.brief_content ?? '';
    try {
      const detail = await requestJson('https://api.juejin.cn/content_api/v1/article/detail', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ article_id: info.article_id, client_type: 2608 }) });
      const detailInfo = detail?.data?.article_info;
      content = detailInfo?.mark_content || detailInfo?.content || content;
    } catch { /* 保留真实搜索摘要 */ }
    return content.length >= 80 ? makePost('juejin', `https://juejin.cn/post/${info.article_id}`, info.title, content) : null;
  }));
  return posts.filter((post): post is InterviewPost => Boolean(post));
}

async function githubSearch(endpoint: string, query: string): Promise<any[]> {
  const result = await requestJson(`https://api.github.com/search/${endpoint}?q=${encodeURIComponent(query)}&per_page=10`);
  return Array.isArray(result.items) ? result.items : [];
}

export async function scrapeGithub(company: string, jobTitle: string): Promise<InterviewPost[]> {
  const coreJobTitle = extractCoreJobTitle(jobTitle);
  const [repositories, issues] = await Promise.all([githubSearch('repositories', `${company} ${coreJobTitle} 面经`).catch(() => []), githubSearch('issues', `${company} ${coreJobTitle} 面经`).catch(() => [])]);
  const posts: InterviewPost[] = [];
  for (const repo of repositories.slice(0, 6)) {
    let content = repo.description ?? '';
    for (const branch of ['main', 'master']) {
      const response = await fetch(`https://raw.githubusercontent.com/${repo.full_name}/${branch}/README.md`, { headers });
      if (response.ok) { const readme = await response.text(); if (readme.length > content.length) content = readme; break; }
    }
    if (content.length >= 80) posts.push(makePost('github', repo.html_url, repo.name, content));
  }
  for (const issue of issues.slice(0, 6)) { const content = `${issue.title ?? ''}\n${issue.body ?? ''}`; if (content.length >= 80) posts.push(makePost('github', issue.html_url, issue.title ?? 'GitHub issue', content)); }
  return posts;
}

export async function scrapeNowcoder(company: string, jobTitle: string): Promise<InterviewPost[]> {
  const coreJobTitle = extractCoreJobTitle(jobTitle);
  const terms = /总账|财务|会计|跨境/.test(coreJobTitle) ? ['总账实习生 面经', '财务 面经', '会计 面经', '财经 面试', '实习 面试'] : [`${coreJobTitle} 面经`];
  const unique = new Map<string, InterviewPost>();
  for (const term of terms) {
    const search = await requestJson('https://gw-c.nowcoder.com/api/sparta/pc/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: `${company} ${term}`, page: 1, pageSize: 10 }) });
    if (search?.success !== true) throw new Error(`牛客公开搜索失败：${search?.msg ?? '未知响应'}`);
    for (const record of search?.data?.records ?? []) { const data = record?.data ?? {}; const moment = data.momentData ?? {}; const title = moment.title ?? record.title ?? `${company} ${coreJobTitle} 牛客面经`; const content = moment.content ?? moment.text ?? data.content ?? ''; if (content.length >= 80) { const post = makePost('nowcoder', `https://www.nowcoder.com/feed/main/detail/${moment.id ?? record.entityDataId}`, title, content); unique.set(post.sourceUrl, post); } }
  }
  return [...unique.values()];
}

export const scrapers = { juejin: scrapeJuejin, github: scrapeGithub, nowcoder: scrapeNowcoder, zcmima: scrapeZcmima };
