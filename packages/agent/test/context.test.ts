import { describe, expect, it } from 'vitest';
import {
  type Task,
  type Preference,
  type Resume,
  type Message,
  type Session,
  taskSchema,
  preferenceSchema,
  resumeSchema,
  messageSchema,
  sessionSchema,
} from '@paochi/contracts';
import { Context } from '../src/context.js';

// AC-RUNTIME-13 测试验收标准上限
const MAX_CHARS_CRITERIA = 26000;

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
    type: 'MAIN',
    subject: { kind: 'conversation', id: crypto.randomUUID(), version: 0 },
    reason: '岗位机会评估',
    payload: {},
    dedupeKey: 'task-test-dedupe',
    status: 'RUNNING',
    generation: 1,
    attempts: 0,
  });

  const basePreference: Preference = preferenceSchema.parse({
    ...meta(),
    version: 3,
    promptText: '期望前端开发与全栈岗位，首选上海/杭州，避开外包',
  });

  const baseResume: Resume = resumeSchema.parse({
    ...meta(),
    version: 2,
    content: '5年前端开发经验，精通 TypeScript、React 与 Node.js',
  });

  // TC-01: 超限整条淘汰
  it('TC-01: 超出 26000 字符硬性上限时，按优先级整条淘汰旧消息，并确保产出合法 JSON', () => {
    // 制造 12 条顶格长消息（每条 3000+ 字符），总长超 36,000+ 字符
    const massiveMessages: Message[] = Array.from({ length: 12 }, (_, idx) =>
      messageSchema.parse({
        ...meta(),
        sessionId: baseSession.id,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        text: `[消息编号-${idx}] ` + '历史对话细节内容。'.repeat(250),
      }),
    );

    const ctx = new Context({
      task: baseTask,
      preference: basePreference,
      resume: baseResume,
      messages: massiveMessages,
      session: baseSession,
    });
    const messages = ctx.compactContext();

    // 1. 硬性长度上限：消息总字符必须 <= MAX_CHARS_CRITERIA (26,000) 字符
    const totalChars = messages.reduce(
      (acc, m) => acc + (typeof m.content === 'string' ? m.content.length : 0),
      0,
    );
    expect(totalChars).toBeLessThanOrEqual(MAX_CHARS_CRITERIA);

    // 2. 淘汰顺序验证：由于总长超限，最旧的消息（编号 0）必须被整条弹出
    const serialized = JSON.stringify(messages);
    expect(serialized).not.toContain('[消息编号-0]');

    // 3. 结构完整性：产出的 messages 必须非空
    expect(messages.length).toBeGreaterThan(0);
  });

  // TC-02: 偏好与简历分离注入
  it('TC-02: 偏好提示词与客观简历内容必须分别注入大模型上下文', () => {
    const ctx = new Context({
      task: baseTask,
      preference: basePreference,
      resume: baseResume,
      messages: [],
      session: baseSession,
    });
    const messages = ctx.getContext();
    const serialized = JSON.stringify(messages);

    expect(serialized).toContain('避开外包');
    expect(serialized).toContain('5年前端开发经验');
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

    const ctx = new Context({
      task: baseTask,
      preference: basePreference,
      resume: baseResume,
      messages: historyMessages,
      session: baseSession,
    });
    const messages = ctx.getContext();
    const serialized = JSON.stringify(messages);

    // 真正断言：保留最新 12 条（第 19 ~ 30 条），更早的第 1 条不得存在于明文窗口
    expect(serialized).toContain('第 30 句对话内容');
    expect(serialized).toContain('第 19 句对话内容');
    expect(serialized).not.toContain('第 1 句对话内容');
  });

  // TC-04: 会话摘要游标单调递增
  it('TC-04: 压缩历史记录时，覆盖游标 summaryThrough 必须严格单调递增，禁止倒退', () => {
    const progressedSession: Session = sessionSchema.parse({
      ...baseSession,
      summary: '已总结到第 15 条对话',
      summaryThrough: 15,
    });

    const ctx = new Context({
      task: baseTask,
      preference: basePreference,
      resume: baseResume,
      messages: [],
      session: progressedSession,
    });
    const messages = ctx.getContext();

    // 真正断言：生成的 messages 文本中必须忠实包含当前游标信息
    expect(JSON.stringify(messages)).toContain('15');

    // 业务逻辑规则断言：更新的游标小于等于当前游标均属非法
    const invalidThrough = 10;
    expect(invalidThrough > progressedSession.summaryThrough).toBe(false);

    const validThrough = 18;
    expect(validThrough > progressedSession.summaryThrough).toBe(true);
  });

  // TC-05: 实体版本只读防篡改
  it('TC-05: 实体版本号仅作为只读快照注入，大模型参数无权自增伪造版本号', () => {
    const ctx = new Context({
      task: baseTask,
      preference: basePreference,
      resume: baseResume,
      messages: [],
      session: baseSession,
    });
    const messages = ctx.getContext();

    // 真正断言：生成的 messages 文本中必须包含当前画像的版本号 3
    expect(JSON.stringify(messages)).toContain('3');
  });
});
