import type { AgentRuntimeType, CodexModelOption } from '@paochi/contracts';

export interface WebJobItem {
  id: string;
  title: string;
  company: string;
  salary: string;
  location: string;
  matchScore: number;
  tags: string[];
  recommended: boolean;
  applied: boolean;
  archived: boolean;
  updatedAt: string;
  jdSummary: string;
  jdFull: string;
  sourceUrl?: string;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachedJobs?: WebJobItem[];
  timestamp: string;
  runtimeType?: AgentRuntimeType;
  modelLabel?: string;
}

export const DEFAULT_CODEX_MODELS: CodexModelOption[] = [
  { slug: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', source: 'codex', defaultReasoningLevel: 'low' },
  { slug: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', source: 'codex', defaultReasoningLevel: 'medium' },
  { slug: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', source: 'codex', defaultReasoningLevel: 'medium' },
  { slug: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', source: 'codex', defaultReasoningLevel: 'low' },
  { slug: 'gpt-6-luna', displayName: 'GPT-6-Luna', source: 'codex', defaultReasoningLevel: 'medium' },
  { slug: 'agentrouter/claude-opus-4-8', displayName: 'Claude Opus 4.8 · AgentRouter', source: 'magpie', defaultReasoningLevel: 'medium' },
  { slug: 'auto/glm-5.3-flash', displayName: 'GLM-5.3-Flash · routing group', source: 'magpie', defaultReasoningLevel: 'high' },
  { slug: 'bailian/kimi-k2.7-code', displayName: 'Kimi K2.7 Code · Bailian', source: 'magpie', defaultReasoningLevel: null },
  { slug: 'volcengine/ark-code-latest', displayName: 'ark-code-latest · 火山 Coding Plan', source: 'magpie', defaultReasoningLevel: 'medium' },
];

export interface AutonomousTaskItem {
  id: string;
  title: string;
  status: 'running' | 'queued' | 'done';
  statusLabel: string;
  updatedAt?: string;
  paused?: boolean;
}

export interface DutySlot {
  hourLabel: string;
  density: 0 | 1 | 2 | 3;
  summary: string;
}

export interface CruiseLogEntry {
  time: string;
  text: string;
}

export const INITIAL_JOBS: WebJobItem[] = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    title: '高级前端工程师 (React / AI 工作台)',
    company: '星云智算',
    salary: '32-48K · 15薪',
    location: '上海 · 徐汇',
    matchScore: 95,
    tags: ['React 19', 'TypeScript', 'Agent UI', '双休'],
    recommended: true,
    applied: false,
    archived: false,
    updatedAt: '03:40 自动捕获',
    jdSummary: '负责 AI Agent 桌面与 Web 工作台架构设计，主导流式交互、富文本与多栏联动性能调优。',
    jdFull:
      '岗位职责：\n1. 主导核心 AI 协同工作台前端架构，使用 React 19、TypeScript、Vite 构建高性能单页与桌面客户端。\n2. 设计流畅的拖拽编排、流式 SSE 对话渲染与局部状态增量同步体系。\n3. 与设计及后端团队紧密协作，打磨极简克制的桌面级交互质感。\n\n任职要求：\n1. 4 年以上现代前端工程经验，精通 React 渲染机制与 TypeScript 类型系统。\n2. 有复杂工作台、IDE 类工具或 AI 产品交互落地经验者优先。\n3. 对界面留白、动效阻尼及细节一致性有高标准追求。',
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    title: '资深全栈工程师 (TypeScript / Electron)',
    company: '清风数科',
    salary: '30-45K · 14薪',
    location: '杭州 · 余杭',
    matchScore: 91,
    tags: ['Electron', 'Node.js', 'SQLite', '远程友好'],
    recommended: true,
    applied: false,
    archived: false,
    updatedAt: '05:15 已配简历',
    jdSummary: '构建本地优先（Local-First）生产力桌面工具，打通 Electron 主进程与本地自动化引擎。',
    jdFull:
      '岗位职责：\n1. 负责桌面端跨平台应用开发与本地 HTTP/IPC 通信链路优化。\n2. 设计轻量可扩展的状态契约与自动化任务调度面板。\n\n任职要求：\n1. 熟练掌握 TypeScript 全栈开发，了解 Electron 打包与进程隔离。\n2. 具备 Playwright 或浏览器自动化工具链实践经验。',
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    title: 'AI 应用前端专家',
    company: '光年实验室',
    salary: '35-55K',
    location: '北京 · 海淀',
    matchScore: 88,
    tags: ['LLM', 'Canvas', 'SSE', '弹性办公'],
    recommended: true,
    applied: false,
    archived: false,
    updatedAt: '07:20 薪资核验',
    jdSummary: '打造下一代多模态智能体协同界面，探索零负担人机协作交互范式。',
    jdFull:
      '岗位职责：\n1. 负责智能体对话流、结构化卡片与上下文引用交互落地。\n2. 持续优化首屏加载与长列表虚拟滚动帧率。\n\n任职要求：\n1. 5 年左右前端经验，具备扎实的状态管理与浏览器渲染原理功底。\n2. 对 AIGC / Agent 工具生态有深入实践。',
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    title: '前端架构师 (设计系统方向)',
    company: '微澜科技',
    salary: '38-52K · 16薪',
    location: '深圳 · 南山',
    matchScore: 84,
    tags: ['Design System', 'Vite', 'A11y', '双休'],
    recommended: false,
    applied: false,
    archived: false,
    updatedAt: '06:10 自动入库',
    jdSummary: '统一多条产品线的组件库与视觉令牌规范，推进前端工程化与自动化测试覆盖。',
    jdFull:
      '岗位职责：\n1. 建设高可用企业级组件库与 Design Token 体系。\n2. 制定前端单元测试与端到端冒烟基线，保障高频迭代稳定性。\n\n任职要求：\n1. 精通 React 生态及无障碍规范，有主导中大型组件库经验。',
  },
  {
    id: '11111111-1111-4111-8111-111111111105',
    title: 'Web 客户端研发工程师',
    company: '知行云',
    salary: '25-38K · 14薪',
    location: '上海 · 浦东',
    matchScore: 81,
    tags: ['React', 'Tailwind', 'WebSocket'],
    recommended: false,
    applied: false,
    archived: false,
    updatedAt: '04:45 风险排查',
    jdSummary: '负责云端协作文档与数据看板前端功能迭代，保证多端一致的交互流畅度。',
    jdFull:
      '岗位职责：\n1. 负责数据表格、筛选面板与实时通知系统前端开发。\n2. 排查前端性能瓶颈，提升弱网与大数据量下的响应速度。\n\n任职要求：\n1. 3 年以上 React 开发经验，代码风格整洁严谨。',
  },
];

export const INITIAL_AUTONOMOUS_TASKS: AutonomousTaskItem[] = [
  { id: 't1', title: '全网定时搜岗 (2/4 渠道并发扫描中)', status: 'running', statusLabel: '进行中' },
  { id: 't2', title: '为「星云智算」生成 React 19 架构面试押题', status: 'queued', statusLabel: '排队中' },
  { id: 't3', title: '自动过滤低匹配外包与大小周岗位 (已滤 38 岗)', status: 'done', statusLabel: '04:05' },
  { id: 't4', title: '跟进昨日「云帆科技」投递已读回执', status: 'done', statusLabel: '03:20' },
];

export const DUTY_SLOTS_24H: DutySlot[] = [
  { hourLabel: '00:00', density: 2, summary: '00:00–02:00 扫描 4 渠道 · 捕获 28 岗' },
  { hourLabel: '02:00', density: 3, summary: '02:00–04:00 过滤 38 低匹配 · 锁定「星云智算」' },
  { hourLabel: '04:00', density: 3, summary: '04:00–06:00 生成 3 份定制简历与开场白' },
  { hourLabel: '06:00', density: 2, summary: '06:00–08:00 薪资核验与风险排查完成' },
  { hourLabel: '08:00', density: 1, summary: '08:00–10:00 投递回执追踪' },
  { hourLabel: '10:00', density: 1, summary: '10:00–12:00 增量岗位巡检' },
  { hourLabel: '12:00', density: 0, summary: '12:00–14:00 低频静默巡航' },
  { hourLabel: '14:00', density: 2, summary: '14:00–16:00 实时补充新发布岗位 19 个' },
  { hourLabel: '16:00', density: 3, summary: '16:00–18:00 正在并发扫描 4 个渠道' },
  { hourLabel: '18:00', density: 1, summary: '18:00–20:00 晚间队列待命' },
  { hourLabel: '20:00', density: 0, summary: '20:00–22:00 待执行' },
  { hourLabel: '22:00', density: 0, summary: '22:00–24:00 待执行' },
];

export const CRUISE_LOGS: CruiseLogEntry[] = [
  { time: '03:40', text: '全网巡航捕获「星云智算 · 高级前端工程师」(95%)' },
  { time: '04:05', text: '自动淘汰 38 个外包与低匹配岗位' },
  { time: '05:15', text: '完成「清风数科」定制简历微调' },
  { time: '07:20', text: '核验「光年实验室」薪资区间并更新卡片' },
];
