import type { ModelPort as ModelPortContract } from '@paochi/contracts';

export interface StructuredJdResult {
  isRealJob: boolean;
  title: string;
  summary: string;
  formattedText: string;
  location?: string;
  salary?: string;
  tags: string[];
}

const NAV_OR_FOOTER_LINE =
  /^(首页|社会招聘|校园招聘|校招公告|关于我们|加入我们|人在\s*OPPO|工作地点|员工故事|个人中心|登录|注册|登录\/注册|常见问题|搜索|筛选|清空选项|清除全部|职位类别|职位标签|紧缺|人才专项|关注我们|安全中心|隐私中心|帮助中心|新闻中心|隐私政策|用户协议|投资者关系|解决方案|产品|声动|简|繁|EN|已截止|职位介绍|使用简历深度优化功能.*|Corporate Address|Privacy|Terms|Cookie|Copyright\s*©|沪ICP备|京ICP备|粤ICP备|浙ICP备|网申|笔试|面试|校招流程|校招流程说明)/i;

const TECH_TAGS = [
  'React',
  'TypeScript',
  'JavaScript',
  'Node.js',
  'Python',
  'Java',
  'Go',
  'C++',
  'Rust',
  'SQLite',
  'PostgreSQL',
  'LLM',
  'Agent',
  '大模型',
  '深度学习',
  '机器学习',
  '多模态',
  'NLP',
  '强化学习',
  '前端',
  '后端',
  '全栈',
  '算法',
  '音视频',
  '计算成像',
];

const CITIES = ['北京', '上海', '深圳', '广州', '杭州', '成都', '南京', '武汉', '西安', '东莞', '苏州', '重庆', '厦门'];

export function cleanRawPageText(raw: string): string {
  const noDebug = raw.replace(/^DOM rowSelector candidates:.*$/gim, '');
  const lines = noDebug
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (NAV_OR_FOOTER_LINE.test(l)) return false;
      return true;
    });
  return lines.join('\n').trim();
}

export function sliceSingleJobText(cleaned: string, targetTitle: string): string {
  const idx = cleaned.indexOf(targetTitle);
  let sliced = idx >= 0 ? cleaned.slice(idx) : cleaned;

  // Skip the repeated title line itself when inspecting body
  if (sliced.startsWith(targetTitle)) {
    sliced = sliced.slice(targetTitle.length).trim();
  }

  // Stop before the next job item card if the site concatenated multiple jobs on one page
  const nextJobBoundary = sliced.search(
    /\n[^\n]{2,45}(?:工程师|研究员|开发|算法|产品经理|设计师|架构师|专家)[^\n]*[\s\S]{0,25}\d{4}-\d{2}-\d{2}\s*发布/,
  );
  if (nextJobBoundary > 60) {
    sliced = sliced.slice(0, nextJobBoundary).trim();
  }

  // Also stop before a known Tencent-style next card marker
  const nextTagBoundary = sliced.search(/\n[^\n]{2,30}\n[^\n]{2,20}\s*｜\s*(?:日常实习|应届实习|校招|社招)/);
  if (nextTagBoundary > 60) {
    sliced = sliced.slice(0, nextTagBoundary).trim();
  }

  return sliced.trim();
}

export function isRealJdText(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 60) return false;
  return /(职责|要求|负责|熟悉|参与|学历|经验|工作内容|任职|研究|预研|研发|加分|技能)/.test(clean);
}

export function extractStructuredJd(rawText: string, rawTitle: string): StructuredJdResult {
  const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 80);
  const cleaned = cleanRawPageText(rawText);
  const sliced = sliceSingleJobText(cleaned, title);

  if (!isRealJdText(sliced)) {
    return {
      isRealJob: false,
      title,
      summary: '',
      formattedText: '',
      tags: [],
    };
  }

  const city = CITIES.find((c) => sliced.includes(c));
  const salaryMatch = sliced.match(/(\d+\s*[kK]\s*[-–~]\s*\d+\s*[kK](?:\s*[·•]\s*\d+薪)?)/);
  const salary = salaryMatch ? salaryMatch[1]!.replace(/\s+/g, '') : undefined;
  const tags = TECH_TAGS.filter((t) => new RegExp(t.replace('+', '\\+'), 'i').test(`${title} ${sliced}`)).slice(0, 5);

  // Format sections and bullet points cleanly with line breaks
  const formattedText = sliced
    .replace(/(岗位职责|工作职责|工作内容|职位描述|二、\s*具体职责)[:：]?/g, '\n【岗位职责】\n')
    .replace(/(任职要求|岗位要求|职位要求|资格要求|三、\s*任职要求)[:：]?/g, '\n【任职要求】\n')
    .replace(/(岗位资源|加分项|福利待遇)[:：]?/g, '\n【加分与资源】\n')
    .replace(/\s+([1-9]\d?[、.．])/g, '\n$1')
    .replace(/\s+((?:核心职责|辅助职责|教育背景|核心技术能力|工程基础|AI开发经验|工具熟练度|问题解决能力|个人特质)(?:（[^）]*）)?[:：])/g, '\n$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const firstMeaningfulLine =
    formattedText
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 12 && !l.startsWith('【')) ?? formattedText.slice(0, 120);

  return {
    isRealJob: true,
    title,
    summary: firstMeaningfulLine.slice(0, 140),
    formattedText,
    location: city,
    salary,
    tags,
  };
}

export async function refineJdWithModel(
  model: ModelPortContract,
  input: {
    title: string;
    company: string;
    slicedText: string;
    stage1: StructuredJdResult;
    onLog?: (msg: string) => void;
  },
): Promise<StructuredJdResult> {
  try {
    const prompt = [
      '你是严谨的招聘 JD 清洗助手。请核验以下文本是否为真实具体的在招岗位（而非首页导航、广告语、已截止公告或解决方案页），剔除重复标题/城市/薪资元数据和按钮广告词，提纯为结构化 JSON。',
      `公司: ${input.company}`,
      `候选标题: ${input.title}`,
      '原始文本:',
      input.slicedText.slice(0, 1800),
      '要求：',
      '1. responsibilities 和 requirements 必须拆分成逐条精炼短句（每条一句话，不要粘成一整段）。',
      '2. summary 用一句话概括核心职责与技术方向，禁止包含“使用简历优化”“已截止”等页面按钮文案。',
      '3. tags 最多提取 4 个核心技术或岗位标签。',
      '严格只输出合法 JSON（不要 markdown 代码块）：',
      '{"isRealJob":boolean,"title":string,"summary":string,"location":string|null,"salary":string|null,"tags":string[],"responsibilities":string[],"requirements":string[]}',
    ].join('\n');

    const res = await Promise.race([
      model.callModel({
        messages: [{ role: 'user', content: prompt }],
        tools: [],
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 12000)),
    ]);

    if (!res) {
      input.onLog?.(`AI 提纯超时回退规则: ${input.company} - ${input.title}`);
      return input.stage1;
    }

    const content = typeof res.text === 'string' ? res.text.trim() : '';
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      input.onLog?.(`AI 提纯未返回 JSON 回退规则: ${input.company} - ${input.title}`);
      return input.stage1;
    }
    const parsed = JSON.parse(jsonMatch[0]) as {
      isRealJob?: boolean;
      title?: string;
      summary?: string;
      location?: string | null;
      salary?: string | null;
      tags?: string[];
      responsibilities?: string[];
      requirements?: string[];
    };

    if (parsed.isRealJob === false) {
      input.onLog?.(`AI 判定非真实岗位已过滤: ${input.company} - ${input.title}`);
      return { ...input.stage1, isRealJob: false };
    }

    const respLines =
      Array.isArray(parsed.responsibilities) && parsed.responsibilities.length > 0
        ? `【岗位职责】\n${parsed.responsibilities.map((r, i) => `${i + 1}. ${r.trim()}`).join('\n')}`
        : '';
    const reqLines =
      Array.isArray(parsed.requirements) && parsed.requirements.length > 0
        ? `【任职要求】\n${parsed.requirements.map((r, i) => `${i + 1}. ${r.trim()}`).join('\n')}`
        : '';
    const formatted = [respLines, reqLines].filter(Boolean).join('\n\n') || input.stage1.formattedText;

    input.onLog?.(`AI 提纯成功: ${input.company} - ${parsed.title?.trim() || input.stage1.title}`);
    return {
      isRealJob: true,
      title: parsed.title?.trim() || input.stage1.title,
      summary: parsed.summary?.trim() || input.stage1.summary,
      formattedText: formatted,
      location: parsed.location ?? input.stage1.location,
      salary: parsed.salary ?? input.stage1.salary,
      tags: Array.isArray(parsed.tags) && parsed.tags.length > 0 ? parsed.tags.slice(0, 4) : input.stage1.tags,
    };
  } catch (err) {
    input.onLog?.(`AI 提纯异常回退规则: ${err instanceof Error ? err.message : String(err)}`);
    return input.stage1;
  }
}

// 保留来源原文，按招聘页面的章节和编号恢复段落。
export function formatJobDetail(raw: string): string {
  const text = raw.replace(/<br\s*\/?>|<\/(?:p|li|div|h[1-6])>/gi, '\n')
    .replace(/<\/?(?:span|strong|em|b|p|ol|ul|div|li|h[1-6])(?:\s[^>]*)?>/gi, '')
    .replace(/&nbsp;|\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/\*\*/g, '')
    .replace(/^(?:职位介绍|DOM rowSelector candidates:.*|立即投递|申请职位|分享职位)$/gm, '')
    .replace(/(?:^|\s+)(?:[一二三四五六七八九十]、)(?=职位说明|具体工作内容|职位要求|岗位职责|任职要求)/g, '\n')
    .replace(/(【?具体工作内容】?|【?职位要求】?)\s+(?=核心职责：|教育背景：)/g, '$1\n')
    .replace(/(^|\n|[。；]\s*)(?:#{1,5}\s*|【)?(职位说明|具体工作内容|职位信息|岗位职责|职位职责|工作职责|工作内容|职位描述|岗位描述|任职要求|职位要求|岗位要求|任职资格|岗位资格|加分项|福利待遇|核心职责|辅助职责|教育背景|核心技术能力（必备）|个人特质|Responsibilities|Qualifications|Requirements)(?:】|[：:]|(?=\s|$))/gi,
      '$1\n【$2】\n')
    .replace(/([。；！])\s*(?=\d{1,2}[、.．](?!\d)|[（(]\d{1,2}[）)])/g, '$1\n')
    .replace(/[ \t]+(?=\d{1,2}[、.．](?!\d)|工程基础：|AI开发经验：|工具熟练度：|问题解决能力：|技术热情：|协作精神：)/g, '\n');
  return text.split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}
