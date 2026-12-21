import { describe, expect, it } from 'vitest';
import { buildInterviewCampaignFromPosts, passesJobGate, resolveCompanyJobTags } from '../src/interview.js';
import { cleanZcmimaArticle, extractCoreJobTitle } from '../../infrastructure/src/interview-scrapers.js';

const post = (title: string, content: string) => ({ id: title, source: 'manual', sourceUrl: `https://example.test/${title}`, title, content, contentHash: title, fetchedAt: new Date().toISOString() });

describe('interview job gates and evidence extraction', () => {
  it('creates a long-tail finance tag immediately', () => {
    const campaign = buildInterviewCampaignFromPosts([post('跨境财务实习生面经', '一面 问题：请说明跨境财务结算和汇率风险如何处理。')], '影石', '跨境财务实习生');
    expect(campaign.jobTags).toContain('cross_border_finance');
    expect(campaign.questions[0]?.evidenceSpan).toBeTruthy();
  });
  it('keeps company-scoped job tags distinct', () => {
    const fast = buildInterviewCampaignFromPosts([post('AI应用开发面经', '一面 问题：Agent 工具调用如何设计？')], '快手', 'AI应用开发');
    const byte = buildInterviewCampaignFromPosts([post('AI应用开发面经', '一面 问题：应用系统如何做缓存设计？')], '字节跳动', 'AI应用开发');
    expect(fast.jobTags).toContain('ai_application');
    expect(byte.jobTags).toContain('ai_application');
    expect(fast.company).not.toBe(byte.company);
  });
  it('splits a multi-round post into round-specific evidence', () => {
    const campaign = buildInterviewCampaignFromPosts([post('后端面经', '一面 问题：JVM 如何排查？\n二面 问题：如何设计高并发系统？')], '字节跳动', '后端开发');
    expect(campaign.questions.length).toBeGreaterThanOrEqual(2);
    expect(new Set(campaign.questions.map(q => q.round)).size).toBeGreaterThan(1);
    expect(campaign.heatmap.length).toBeGreaterThan(0);
  });
  it('does not reject finance content because of a campus activity word', () => {
    const financePost = post('影石创新总账管培生面试题库', '面试问题目录 活动 财务核算 总账费用凭证');
    expect(passesJobGate(financePost, '总账实习生', ['finance'])).toBe(true);
  });
  it('marks curated question-bank questions and gives them a public-directory outline', () => {
    const campaign = buildInterviewCampaignFromPosts([{
      ...post('影石创新总账管培生题库', '1. 对外付款流程及报销流程审核的重点在哪？'),
      source: 'zcmima',
    }], '影石', '总账实习生');
    expect(campaign.questions[0]?.provenance).toBe('curated');
    expect(campaign.questions[0]?.answerOutline).toContain('公开题目目录');
  });
  it('cleans zcmima site chrome and keeps the public question directory', () => {
    const content = cleanZcmimaArticle('<nav>活动 登录</nav><div class="article-text intro-box"><h2>面试问题目录</h2><p>1. 总账费用核算如何处理？<br>2. 会计凭证如何装订？</p></div><footer>相关推荐</footer>');
    expect(content).toContain('总账费用核算');
    expect(content).not.toContain('相关推荐');
    expect(content).not.toContain('登录');
  });
  it('cleans long job titles before matching a post', () => {
    expect(extractCoreJobTitle('测试开发实习生-国际化短视频')).toBe('测试开发');
    expect(extractCoreJobTitle('大数据开发工程师（AI+安全方向）')).toBe('大数据开发');
    expect(extractCoreJobTitle('腾讯云研发效能-后端开发工程师')).toBe('后端开发');
    expect(passesJobGate(post('腾讯后端开发面经', '一面：请解释 Java 线程池参数和故障排查。'), '腾讯云研发效能-后端开发工程师', ['backend'], ['后端开发'])).toBe(true);
    expect(passesJobGate(post('字节客户端开发面经', '一面：请解释 Java 客户端开发和高并发。'), '后端开发', ['backend'], ['后端开发'])).toBe(false);
  });
  it('filters aggregate introductions instead of treating them as questions', () => {
    const campaign = buildInterviewCampaignFromPosts([post('字节跳动技术面经合集', '11.16—11.22 收集的字节跳动技术面经，共 8 场技术面、5 位作者、7 篇原帖，附牛客原帖链接\n一面\n- Redis 如何实现缓存一致性？')], '字节跳动', '后端开发');
    expect(campaign.questions.map(item => item.question)).not.toContain(expect.stringContaining('收集的字节跳动'));
    expect(campaign.questions.some(item => item.question.includes('Redis'))).toBe(true);
  });
  it('short-circuits company tag lookup and keeps company-specific meanings', async () => {
    const rows: Record<string, any[]> = {
      fast: [{ jobTag: 'agent', displayName: 'Agent开发', aliases: ['AI应用开发'], keywords: ['Agent', '智能体'], evidenceCount: 2 }],
      byte: [{ jobTag: 'ai_application', displayName: 'AI应用开发', aliases: [], keywords: ['AI应用'], evidenceCount: 1 }],
    };
    const calls: any[] = [];
    const store = { listCompanyJobTags: (companyId: string) => rows[companyId] ?? [], upsertCompanyJobTag: (...args: any[]) => calls.push(args) } as any;
    await expect(resolveCompanyJobTags(store, 'fast', '快手', 'AI应用开发', { runtimeType: 'codex' })).resolves.toMatchObject({ jobTags: ['agent'], fromCache: true });
    await expect(resolveCompanyJobTags(store, 'byte', '字节跳动', 'AI应用开发', { runtimeType: 'codex' })).resolves.toMatchObject({ jobTags: ['ai_application'], fromCache: true });
    expect(calls).toHaveLength(0);
  });
});
