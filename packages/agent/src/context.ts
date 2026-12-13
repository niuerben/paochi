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
    const defaultInstruction = '依据动态求职偏好与客观个人简历推进任务目标。';
    const snapshot = {
      instruction: data.task.reason || defaultInstruction,
      task: data.task,
      currentReferences: {
        preferenceId: data.preference.id,
        preferenceVersion: data.preference.version,
        resumeId: data.resume.id,
        resumeVersion: data.resume.version,
        subject: data.task.subject,
      },
      preference: {
        ...data.preference,
        promptText: data.preference.promptText.slice(0, 10_000),
      },
      resume: {
        ...data.resume,
        content: data.resume.content.slice(0, 10_000),
      },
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
    const defaultInstruction = '依据动态求职偏好与客观个人简历推进任务目标。';
    const snapshot = {
      instruction: data.task.reason || defaultInstruction,
      task: data.task,
      currentReferences: {
        preferenceId: data.preference.id,
        preferenceVersion: data.preference.version,
        resumeId: data.resume.id,
        resumeVersion: data.resume.version,
        subject: data.task.subject,
      },
      preference: {
        ...data.preference,
        promptText: data.preference.promptText.slice(0, 10_000),
      },
      resume: {
        ...data.resume,
        content: data.resume.content.slice(0, 10_000),
      },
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
    while (size() > limit && snapshot.messages.length > 0) {
      snapshot.messages.shift();
      context = JSON.stringify(snapshot);
    }

    const truncateField = (get: () => string, set: (value: string) => void) => {
      if (size() <= limit) return;
      const text = get();
      if (text.length === 0) return;
      set('');
      context = JSON.stringify(snapshot);
      if (size() > limit) return;
      let lower = 0;
      let upper = text.length;
      while (lower < upper) {
        const length = Math.ceil((lower + upper) / 2);
        set(text.slice(0, length));
        if (size() <= limit) {
          lower = length;
        } else {
          upper = length - 1;
        }
      }
      set(text.slice(0, lower));
      context = JSON.stringify(snapshot);
    };

    truncateField(() => snapshot.resume.content, (v) => { snapshot.resume.content = v; });
    truncateField(() => snapshot.preference.promptText, (v) => { snapshot.preference.promptText = v; });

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
