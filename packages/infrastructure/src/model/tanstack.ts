import { chat, maxIterations, toolDefinition, type ToolCall } from '@tanstack/ai';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import type { ModelPort, ModelInput, ModelResult } from '../../../application/src/ports/model.js';
import { DomainError } from '../../../domain/src/common.js';
export class TanStackModel implements ModelPort {
  get configured() {
    return !!this.config.key && !!this.config.model;
  }
  constructor(private config: { key?: string; model?: string; baseUrl?: string }) {}
  configure(config: { key: string; model: string; baseUrl: string }) {
    this.config = { ...config };
  }
  async complete(input: ModelInput): Promise<ModelResult> {
    if (!this.configured)
      throw new DomainError('MODEL_NOT_CONFIGURED', '请配置 MODEL_API_KEY 和 MODEL_NAME', 503);
    const controller = new AbortController();
    const abort = () => controller.abort(input.signal.reason);
    input.signal.addEventListener('abort', abort, { once: true });
    if (input.signal.aborted) abort();
    let text = '';
    let calls: ToolCall[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let modelError: string | undefined;
    const config = { ...this.config };
    try {
      const stream = chat({
        adapter: openaiCompatibleText(config.model!, {
          apiKey: config.key!,
          baseURL: config.baseUrl ?? 'https://api.openai.com/v1',
          api: 'chat-completions',
          maxRetries: 0,
        }),
        messages: input.messages.map((m) => ({
          role: m.role,
          content: m.content,
          toolCalls: m.tool_calls,
          toolCallId: m.tool_call_id,
        })),
        systemPrompts: [input.system],
        runId: input.runId,
        threadId: input.sessionId,
        abortController: controller,
        agentLoopStrategy: maxIterations(1),
        modelOptions: { max_completion_tokens: 2500 },
        tools: input.tools.map((t) =>
          toolDefinition({ name: t.name, description: t.description, inputSchema: t.parameters }),
        ),
        middleware: [
          {
            name: 'paochi-step',
            onToolPhaseComplete: (_ctx, info) => {
              calls = info.toolCalls;
            },
            onUsage: (_ctx, u) => {
              inputTokens = u.promptTokens ?? 0;
              outputTokens = u.completionTokens ?? 0;
            },
          },
        ],
      });
      for await (const event of stream) {
        const e = event as unknown as Record<string, unknown>;
        if (e.type === 'RUN_ERROR') modelError = String(e.message);
        if (e.type === 'TEXT_MESSAGE_CONTENT' || e.type === 'TEXT_MESSAGE_CHUNK')
          text += String(e.delta ?? '');
        if (!['RUN_STARTED', 'RUN_FINISHED', 'RUN_ERROR'].includes(String(e.type)))
          input.onEvent(e as { type: string });
      }
      input.signal.throwIfAborted();
      if (modelError) throw new Error(modelError);
      if (!text && !calls.length) throw new Error('模型未返回内容或工具调用');
      return {
        message: {
          role: 'assistant',
          content: text || null,
          ...(calls.length
            ? {
                tool_calls: calls.map((c) => ({
                  id: c.id,
                  type: 'function' as const,
                  function: c.function,
                })),
              }
            : {}),
        },
        inputTokens,
        outputTokens,
        model: config.model!,
      };
    } finally {
      input.signal.removeEventListener('abort', abort);
    }
  }
}
