import {
  contextInputSchema,
  contextOutputSchema,
  type ContextInput,
  type ModelMessage,
} from '@paochi/contracts';

export class Context {
  private messages: ModelMessage[] = [];
  private input: ContextInput;

  constructor(input: ContextInput) {
    this.input = contextInputSchema.parse(input);
    this.assembleMessages();
  }

  private assembleMessages(): void {
    const data = this.input;
    const defaultInstruction = '依据求职画像和有效证据准备材料并推进任务目标。';
    const snapshot = {
      instruction: data.task.reason || defaultInstruction,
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

    const systemContent = JSON.stringify(snapshot);
    const systemMessage: ModelMessage = {
      role: 'system',
      content: systemContent,
    };

    const historyMessages: ModelMessage[] = snapshot.messages.map((m) => ({
      role: m.role,
      content: m.text,
    }));

    this.messages = [systemMessage, ...historyMessages];
  }

  getContext(): ModelMessage[] {
    return structuredClone(this.messages);
  }

  compactContext(): ModelMessage[] {
    const limit = 26_000;
    const data = this.input;
    const defaultInstruction = '依据求职画像和有效证据准备材料并推进任务目标。';
    const snapshot = {
      instruction: data.task.reason || defaultInstruction,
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

    const size = () => JSON.stringify([
      { role: 'system', content: JSON.stringify(snapshot) },
      ...snapshot.messages.map((message) => ({ role: message.role, content: message.text })),
    ]).length;
    let context = JSON.stringify(snapshot);
    while (size() > limit && snapshot.evidences.length > 0) {
      snapshot.evidences.shift();
      context = JSON.stringify(snapshot);
    }
    while (size() > limit && snapshot.messages.length > 0) {
      snapshot.messages.shift();
      context = JSON.stringify(snapshot);
    }
    while (size() > limit) {
      let index = snapshot.profile.entries.findIndex((entry) => entry.kind === 'soft_preference');
      if (index < 0) {
        index = snapshot.profile.entries.findIndex((entry) => entry.kind === 'capability');
      }
      if (index < 0) break;
      snapshot.profile.entries.splice(index, 1);
      context = JSON.stringify(snapshot);
    }

    if (size() > limit && snapshot.profile.text.length > 0) {
      const text = snapshot.profile.text;
      snapshot.profile.text = '';
      context = JSON.stringify(snapshot);
      if (size() <= limit) {
        let lower = 0;
        let upper = text.length;
        while (lower < upper) {
          const length = Math.ceil((lower + upper) / 2);
          snapshot.profile.text = text.slice(0, length);
          if (size() <= limit) {
            lower = length;
          } else {
            upper = length - 1;
          }
        }
        snapshot.profile.text = text.slice(0, lower);
        context = JSON.stringify(snapshot);
      }
    }

    if (size() > limit) {
      throw new RangeError('上下文在允许的裁剪完成后仍超过 26,000 字符。');
    }

    const systemMessage: ModelMessage = {
      role: 'system',
      content: context,
    };
    const historyMessages: ModelMessage[] = snapshot.messages.map((m) => ({
      role: m.role,
      content: m.text,
    }));

    this.messages = contextOutputSchema.parse([systemMessage, ...historyMessages]);
    return this.getContext();
  }
}
