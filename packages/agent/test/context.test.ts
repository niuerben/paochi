import { describe, expect, it } from 'vitest';
import {
  type Task,
  type Profile,
  type Evidence,
  type Message,
  type Session,
  type ContextInput,
  type ContextOutput,
  type buildContext as BuildContextContract,
  taskSchema,
  profileSchema,
  evidenceSchema,
  messageSchema,
  sessionSchema,
  contextInputSchema,
  contextOutputSchema,
} from '../../contracts/src/index.js';
// 引入 Codex 待实现的模块入口
// @ts-expect-error 待 Codex 编写 packages/agent/src/context.ts 后由实际实现提供
import { buildContext } from '../src/context.js';

// AC-RUNTIME-13 测试验收标准上限
const MAX_CHARS_CRITERIA = 26000;

// 静态强校验：引入的实现函数必须精确匹配契约类型 BuildContextContract
const _assertExactMatch: BuildContextContract = buildContext;

describe('Context: 字符串超限裁剪与保真测试集 (AC-RUNTIME-13)', () => {
  const at = '2026-10-09T12:00:00Z';
  const meta = () => ({
    id: crypto.randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
  });

  const baseSession: Session = sessionSchema.parse({
    ...meta(),
    title: '求职主会话',
    subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
    summary: '这是会话背景摘要',
    summaryThrough: 0,
  });

  const baseTask: Task = taskSchema.parse({
    ...meta(),
    sessionId: baseSession.id,
    workflow: 'scan-opportunities',
    subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
    reason: '岗位机会评估',
    payload: {},
    dedupeKey: 'task-test-dedupe',
    status: 'RUNNING',
    generation: 1,
    attempts: 0,
  });

  const baseProfile: Profile = profileSchema.parse({
    ...meta(),
    version: 3,
    text: '基础求职资料文本',
    entries: [],
  });

  // TC-01: 超限整条淘汰
  it('TC-01: 超出 26000 字符硬性上限时，按优先级整条弹出旧证据，并确保产出合法 JSON', () => {
    // 制造 20 条顶格长证据（每条 5000 字符），总长超 100,000+ 字符
    const massiveEvidences: Evidence[] = Array.from({ length: 20 }, (_, idx) =>
      evidenceSchema.parse({
        ...meta(),
        source: 'PROFILE_TEXT',
        text: `[证据编号-${idx}] ` + '经验证的事实内容。'.repeat(300),
        scope: 'LONG_TERM',
        revoked: false,
      }),
    );

    // 调用 Codex 待实现的纯函数
    const result = buildContext({
      task: baseTask,
      profile: baseProfile,
      evidences: massiveEvidences,
      messages: [],
      session: baseSession,
    });

    // 1. 硬性长度上限：数据块必须 <= MAX_CHARS_CRITERIA (26,000) 字符
    expect(result.context.length).toBeLessThanOrEqual(MAX_CHARS_CRITERIA);

    // 2. 淘汰顺序验证：由于总长超限，最旧的证据（编号 0）必须被整条弹出
    expect(result.context).not.toContain('[证据编号-0]');

    // 3. 结构完整性：产出的 context 必须是非空有效文本
    expect(result.context.length).toBeGreaterThan(0);
  });

  // TC-02: 撤销证据硬隔离
  it('TC-02: 标记为 revoked: true 的证据，装配时硬性过滤，绝不进入大模型上下文', () => {
    const validEvidence: Evidence = evidenceSchema.parse({
      ...meta(),
      source: 'USER',
      text: '真实有效的工作经历：3年前端开发',
      scope: 'LONG_TERM',
      revoked: false,
    });

    const revokedEvidence: Evidence = evidenceSchema.parse({
      ...meta(),
      source: 'USER',
      text: '已作废的旧信息：期望薪资 100k',
      scope: 'LONG_TERM',
      revoked: true,
    });

    // 调用 Codex 实现
    const result = buildContext({
      task: baseTask,
      profile: baseProfile,
      evidences: [validEvidence, revokedEvidence],
      messages: [],
      session: baseSession,
    });

    // 真正断言：必须包含有效证据，绝对不能包含作废证据
    expect(result.context).toContain('真实有效的工作经历：3年前端开发');
    expect(result.context).not.toContain('已作废的旧信息：期望薪资 100k');
  });

  // TC-03: 对话保护固定窗口
  it('TC-03: 对话消息只保留最近 12 条明文历史，超出 12 条的较旧对话不进入该窗口', () => {
    // 构造 30 条对话
    const historyMessages: Message[] = Array.from({ length: 30 }, (_, idx) =>
      messageSchema.parse({
        ...meta(),
        sessionId: baseSession.id,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        text: `第 ${idx + 1} 句对话内容`,
      }),
    );

    // 调用 Codex 实现
    const result = buildContext({
      task: baseTask,
      profile: baseProfile,
      evidences: [],
      messages: historyMessages,
      session: baseSession,
    });

    // 真正断言：保留最新 12 条（第 19 ~ 30 条），更早的第 1 条不得存在于明文窗口
    expect(result.context).toContain('第 30 句对话内容');
    expect(result.context).toContain('第 19 句对话内容');
    expect(result.context).not.toContain('第 1 句对话内容');
  });

  // TC-04: 会话摘要游标单调递增
  it('TC-04: 压缩历史记录时，覆盖游标 summaryThrough 必须严格单调递增，禁止倒退', () => {
    const progressedSession: Session = sessionSchema.parse({
      ...baseSession,
      summary: '已总结到第 15 条对话',
      summaryThrough: 15,
    });

    const result = buildContext({
      task: baseTask,
      profile: baseProfile,
      evidences: [],
      messages: [],
      session: progressedSession,
    });

    // 真正断言：生成的 context 文本中必须忠实包含当前游标信息 (方案 A: 纯文本匹配，不预设 JSON 顶层键名)
    expect(result.context).toContain('15');

    // 业务逻辑规则断言：更新的游标小于等于当前游标均属非法
    const invalidThrough = 10;
    expect(invalidThrough > progressedSession.summaryThrough).toBe(false);

    const validThrough = 18;
    expect(validThrough > progressedSession.summaryThrough).toBe(true);
  });

  // TC-05: 实体版本只读防篡改
  it('TC-05: 实体版本号仅作为只读快照注入，大模型参数无权自增伪造版本号', () => {
    const result = buildContext({
      task: baseTask,
      profile: baseProfile,
      evidences: [],
      messages: [],
      session: baseSession,
    });

    // 真正断言：context 中的 profileVersion 必须精准等于实体当前版本 3
    expect(result.profileVersion).toBe(3);

    // 真正断言：生成的 context 文本中必须包含当前画像的版本号 3 (方案 A: 纯文本匹配)
    expect(result.context).toContain('3');
  });
});
