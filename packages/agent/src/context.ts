import {
  contextInputSchema,
  contextOutputSchema,
  type ContextInput,
  type ContextOutput,
} from '@paochi/contracts';

export function buildContext(input: ContextInput): ContextOutput {
  const data = contextInputSchema.parse(input);
  const limit = 26_000;
  const instructions = {
    'scan-opportunities': '依据求职画像和有效证据评估岗位匹配度、准备度与材料缺项。',
    'prepare-and-apply': '依据求职画像和有效证据准备申请材料，并按任务目标推进投递。',
  };
  const snapshot = {
    instruction: instructions[data.task.workflow],
    task: data.task,
    currentReferences: {
      profileId: data.profile.id,
      profileVersion: data.profile.version,
      subject: data.task.subject,
    },
    profile: {
      ...data.profile,
      text: data.profile.text.slice(0, 10_000),
      entries: data.profile.entries.slice(-30),
    },
    evidences: data.evidences
      .filter((evidence) => !evidence.revoked)
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
      .slice(-20)
      .map((evidence) => ({ ...evidence, text: evidence.text.slice(0, 5_000) })),
    messages: data.messages
      .slice(-12)
      .map((message) => ({ ...message, text: message.text.slice(0, 2_000) })),
    session: data.session,
  };

  let context = JSON.stringify(snapshot);
  while (context.length > limit && snapshot.evidences.length > 0) {
    snapshot.evidences.shift();
    context = JSON.stringify(snapshot);
  }
  while (context.length > limit && snapshot.messages.length > 0) {
    snapshot.messages.shift();
    context = JSON.stringify(snapshot);
  }
  while (context.length > limit) {
    // 保留事实、硬性约束与求职目标，先淘汰软偏好，再淘汰能力条目。
    let index = snapshot.profile.entries.findIndex((entry) => entry.kind === 'soft_preference');
    if (index < 0) {
      index = snapshot.profile.entries.findIndex((entry) => entry.kind === 'capability');
    }
    if (index < 0) break;
    snapshot.profile.entries.splice(index, 1);
    context = JSON.stringify(snapshot);
  }

  if (context.length > limit && snapshot.profile.text.length > 0) {
    const text = snapshot.profile.text;
    snapshot.profile.text = '';
    context = JSON.stringify(snapshot);
    if (context.length <= limit) {
      // 按实际 JSON 长度寻找可保留的最长文本，计入转义字符的开销。
      let lower = 0;
      let upper = text.length;
      while (lower < upper) {
        const length = Math.ceil((lower + upper) / 2);
        snapshot.profile.text = text.slice(0, length);
        if (JSON.stringify(snapshot).length <= limit) {
          lower = length;
        } else {
          upper = length - 1;
        }
      }
      snapshot.profile.text = text.slice(0, lower);
      context = JSON.stringify(snapshot);
    }
  }

  if (context.length > limit) {
    throw new RangeError('上下文在允许的裁剪完成后仍超过 26,000 字符。');
  }

  return contextOutputSchema.parse({ context, profileVersion: data.profile.version });
}
