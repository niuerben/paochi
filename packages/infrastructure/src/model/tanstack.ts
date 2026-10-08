import { chat, maxIterations, toolDefinition, type ToolCall } from '@tanstack/ai';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import type { ModelPort, ModelInput, ModelResult } from '../../../application/src/ports/model.js';
import { DomainError } from '../../../domain/src/common.js';
export class TanStackModel implements ModelPort {
  ready = false;
  connectionError: string | undefined;
  private revision = 0;
  get configured() {
    return !!this.config.key && !!this.config.model;
  }
  constructor(private config: { key?: string; model?: string; baseUrl?: string }) {}
  configure(config: { key: string; model: string; baseUrl: string }) {
    this.config = { ...config };
    this.revision++;
    this.ready = false;
    this.connectionError = undefined;
  }
  async validateConnection() {
    const revision = this.revision;
    this.ready = false;
    this.connectionError = undefined;
    await this.complete({
      system: '连接验证，只回复 OK。',
      messages: [{ role: 'user', content: 'OK' }],
      tools: [],
      runId: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      signal: AbortSignal.timeout(45000),
      onEvent: () => {},
    });
    if (revision === this.revision) this.ready = true;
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
    let finishReason: string | null = null;
    let wireDone = false;
    let wireInvalid = false;
    let wireText = '';
    const wireCalls = new Map<number, ToolCall>();
    const config = { ...this.config };
    const revision = this.revision;
    const isArkDeepSeek =
      new URL(config.baseUrl ?? 'https://api.openai.com/v1').hostname ===
        'ark.cn-beijing.volces.com' && config.model?.startsWith('deepseek-v4');
    try {
      const stream = chat({
        adapter: openaiCompatibleText(config.model!, {
          apiKey: config.key!,
          baseURL: config.baseUrl ?? 'https://api.openai.com/v1',
          api: 'chat-completions',
          maxRetries: 0,
          fetch: async (url, options) => {
            const response = await fetch(url, options);
            if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
            let buffer = '';
            const decoder = new TextDecoder();
            return new Response(response.body.pipeThrough(new TransformStream({
              transform(chunk, controller) {
                controller.enqueue(chunk);
                buffer += decoder.decode(chunk, { stream: true });
                const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
                for (const line of lines) {
                  if (!line.startsWith('data:')) continue;
                  const raw = line.slice(5).trim();
                  if (raw === '[DONE]') { wireDone = true; continue; }
                  try {
                    const data = JSON.parse(raw);
                    if (data.usage) { inputTokens = data.usage.prompt_tokens ?? inputTokens; outputTokens = data.usage.completion_tokens ?? outputTokens; }
                    const choice = data.choices?.[0];
                    if (choice?.finish_reason) finishReason = choice.finish_reason;
                    if (typeof choice?.delta?.content === 'string') wireText += choice.delta.content;
                    for (const part of choice?.delta?.tool_calls ?? []) {
                      const call = wireCalls.get(part.index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
                      if (part.id) call.id = part.id;
                      if (part.function?.name) call.function.name += part.function.name;
                      if (part.function?.arguments) call.function.arguments += part.function.arguments;
                      wireCalls.set(part.index, call);
                    }
                  } catch { wireInvalid = true; }
                }
              },
            })), { status: response.status, statusText: response.statusText, headers: response.headers });
          },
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
        modelOptions: {
          max_completion_tokens: input.maxOutputTokens ?? 8192,
          ...(isArkDeepSeek ? { thinking: { type: 'disabled' } } : {}),
        },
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
              inputTokens = u.promptTokens ?? inputTokens;
              outputTokens = u.completionTokens ?? outputTokens;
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
      if (wireCalls.size) calls = [...wireCalls.values()];
      if (wireText) text = wireText;
      if (modelError && !calls.length && !text) throw new Error(modelError);
      if (!text && !calls.length) throw new Error('模型未返回内容或工具调用');
      return {
        finishReason,
        streamCompleted: wireDone && finishReason !== null && !wireInvalid,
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
    } catch (error) {
      if (input.signal.aborted && input.signal.reason instanceof DomainError) throw error;
      const message = error instanceof Error ? error.message : '模型调用失败';
      const status = message.match(/\b(400|401|403|404|422|429|5\d\d)\b/)?.[1];
      const connectionError = status
        ? `模型接口返回 HTTP ${status}，请检查 API 地址、模型名称和 Key`
        : input.signal.aborted
          ? '模型连接超时，请重试连接验证'
          : message;
      if (revision === this.revision) {
        this.ready = false;
        this.connectionError = connectionError;
      }
      throw new DomainError(status ? 'MODEL_CONNECTION_FAILED' : 'MODEL_NETWORK_FAILED', connectionError, 502);
    } finally {
      input.signal.removeEventListener('abort', abort);
    }
  }
}
