import { z } from 'zod';
import { modelMessageSchema, type ModelMessage, type ModelPort as ModelContract } from '@paochi/contracts';

type Options = ConstructorParameters<ModelContract>[0];
type Input = Parameters<ModelContract['callModel']>[0];
type Output = Awaited<ReturnType<ModelContract['callModel']>>;
type Tool = { name: string; description?: string; parameters: Record<string, unknown> };

export class ModelPort {
  private readonly options: Options;

  constructor(options: Options) {
    this.options = { ...options };
  }

  async callModel(params: Input): Promise<Output> {
    const options = this.options;
    const controller = new AbortController();
    const timeout = options.timeout ?? 90_000;
    const retries = options.max_retries ?? 2;
    const failure = (message: string, retryable: boolean) => Object.assign(new Error(message), { retryable });
    if (!Number.isFinite(timeout) || timeout <= 0 || !Number.isInteger(retries) || retries < 0) {
      throw failure('模型超时必须为正数，重试次数必须为非负整数。', false);
    }
    if (!['Response', 'Chat-Completetions', 'Anthropic Messeages'].includes(options.protocol)) {
      throw failure('不支持的模型协议。', false);
    }
    let url: URL;
    try {
      url = new URL(options.base_url);
    } catch {
      throw failure('模型 base_url 不是有效 URL。', false);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      throw failure('模型 base_url 必须是不含认证信息、查询参数及片段的 HTTP(S) API 基址。', false);
    }
    if (!options.api_key.trim() || !options.model.trim()) throw failure('模型名称和 API 密钥不能为空。', false);

    let messages: ModelMessage[];
    let tools: Tool[];
    try {
      messages = z.array(modelMessageSchema).parse(params.messages);
      const definition = z.object({
        name: z.string().min(1), description: z.string().optional(),
        parameters: z.record(z.string(), z.unknown()).default({ type: 'object', properties: {} }),
      });
      tools = (params.tools ?? []).map((tool) => {
        const wrapped = z.object({ type: z.literal('function'), function: definition }).safeParse(tool);
        return wrapped.success ? wrapped.data.function : definition.parse(tool);
      });
      for (const message of messages) {
        if (message.role === 'tool' && !message.tool_call_id) throw new Error('工具结果缺少 tool_call_id。');
        for (const call of message.tool_calls ?? []) JSON.parse(call.function.arguments);
      }
    } catch {
      throw failure('模型消息或工具定义不符合契约。', false);
    }

    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      for (let attempt = 0; ; attempt++) {
        let response: Response | undefined;
        try {
          response = await (options.protocol === 'Anthropic Messeages'
            ? this.callAnthropic(messages, tools, controller.signal)
            : this.callOpenAI(messages, tools, controller.signal));
          if (!response.ok) {
            const errorBody = await response.text().catch(() => '');
            throw failure(`模型请求失败（HTTP ${response.status}）: ${errorBody}`,
              [408, 409, 429].includes(response.status) || response.status >= 500);
          }
          let text = '';
          const calls = new Map<string, { id: string; name: string; arguments: string }>();
          let complete = false;
          const record = (value: unknown): Record<string, unknown> => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
              throw failure('模型响应包含无效对象。', false);
            }
            return Object.fromEntries(Object.entries(value));
          };
          const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
          const string = (value: unknown): string => typeof value === 'string' ? value : '';
          const addCall = (key: string, id: unknown, name: unknown, args: unknown, delta = false) => {
            const previous = calls.get(key) ?? { id: '', name: '', arguments: '' };
            calls.set(key, {
              id: string(id) || previous.id,
              name: delta ? previous.name + string(name) : string(name) || previous.name,
              arguments: delta ? previous.arguments + string(args) : string(args),
            });
          };
          const consume = (value: unknown, streaming: boolean) => {
            const data = record(value);
            if (data.error || data.type === 'error' || data.type === 'response.failed') {
              const detail = data.error ? record(data.error) : undefined;
              const errorType = string(detail?.type) || string(detail?.code);
              throw failure('模型服务返回错误。',
                ['overloaded_error', 'rate_limit_error', 'server_error', 'api_error'].includes(errorType));
            }
            if (options.protocol === 'Chat-Completetions') {
              const choiceValue = list(data.choices)[0];
              if (!choiceValue) return;
              const choice = record(choiceValue);
              const message = record((streaming ? choice.delta : choice.message) ?? {});
              text += string(message.content);
              for (const [index, value] of list(message.tool_calls).entries()) {
                const call = record(value);
                const fn = record(call.function ?? {});
                addCall(String(call.index ?? index), call.id, fn.name, fn.arguments, streaming);
              }
              if (choice.finish_reason != null) complete = true;
            } else if (options.protocol === 'Response') {
              const type = string(data.type);
              if (type === 'response.output_text.delta') text += string(data.delta);
              if (type === 'response.output_item.added' || type === 'response.output_item.done') {
                const item = record(data.item);
                if (item.type === 'function_call') {
                  const key = String(data.output_index ?? item.id);
                  addCall(key, item.call_id, item.name, item.arguments);
                }
              }
              if (type === 'response.function_call_arguments.delta') {
                addCall(String(data.output_index ?? data.item_id), undefined, undefined, data.delta, true);
              }
              if (type === 'response.function_call_arguments.done') {
                const key = String(data.output_index ?? data.item_id);
                addCall(key, undefined, data.name, data.arguments);
              }
              if (!streaming || type === 'response.completed') {
                const result = streaming ? record(data.response) : data;
                if (result.error || result.status === 'failed') throw failure('模型响应失败。', false);
                if (result.status === 'incomplete') throw failure('模型响应未完成。', false);
                const output = list(result.output);
                if (output.length > 0) {
                  text = '';
                  calls.clear();
                  for (const [index, value] of output.entries()) {
                    const item = record(value);
                    if (item.type === 'function_call') addCall(String(index), item.call_id, item.name, item.arguments);
                    if (item.type === 'message') {
                      for (const value of list(item.content)) {
                        const content = record(value);
                        if (content.type === 'output_text') text += string(content.text);
                      }
                    }
                  }
                }
                complete = true;
              }
              if (type === 'response.incomplete') throw failure('模型响应未完成。', false);
            } else {
              const type = string(data.type);
              if (!streaming) {
                for (const [index, value] of list(data.content).entries()) {
                  const block = record(value);
                  if (block.type === 'text') text += string(block.text);
                  if (block.type === 'tool_use') addCall(String(index), block.id, block.name, JSON.stringify(block.input));
                }
                complete = true;
              } else if (type === 'content_block_start') {
                const block = record(data.content_block);
                if (block.type === 'text') text += string(block.text);
                if (block.type === 'tool_use') addCall(String(data.index), block.id, block.name, '');
              } else if (type === 'content_block_delta') {
                const delta = record(data.delta);
                if (delta.type === 'text_delta') text += string(delta.text);
                if (delta.type === 'input_json_delta') addCall(String(data.index), undefined, undefined, delta.partial_json, true);
              } else if (type === 'content_block_stop') {
                const call = calls.get(String(data.index));
                if (call && !call.arguments) call.arguments = '{}';
              } else if (type === 'message_stop') complete = true;
            }
          };

          if (response.headers.get('content-type')?.includes('text/event-stream')) {
            if (!response.body) throw failure('模型响应流为空。', true);
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let pending = '';
            let dataLines: string[] = [];
            const line = (value: string) => {
              if (value === '') {
                if (dataLines.length > 0) {
                  const payload = dataLines.join('\n');
                  dataLines = [];
                  if (payload === '[DONE]') complete = true;
                  else consume(JSON.parse(payload), true);
                }
              } else if (value.startsWith('data:')) {
                dataLines.push(value.slice(5).replace(/^ /, ''));
              }
            };
            try {
              while (true) {
                const { value, done } = await reader.read();
                pending += decoder.decode(value, { stream: !done });
                let end: number;
                while ((end = pending.search(/[\r\n]/)) >= 0) {
                  if (!done && pending[end] === '\r' && end === pending.length - 1) break;
                  line(pending.slice(0, end));
                  const width = pending[end] === '\r' && pending[end + 1] === '\n' ? 2 : 1;
                  pending = pending.slice(end + width);
                  if (complete) break;
                }
                if (complete) break;
                if (done) {
                  if (pending) line(pending);
                  line('');
                  break;
                }
              }
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
            }
            if (!complete) throw failure('模型响应流意外中断。', true);
          } else {
            consume(await response.json(), false);
          }
          for (const call of calls.values()) {
            if (!call.id || !call.name || !call.arguments) throw failure('模型返回了不完整的工具调用。', false);
            JSON.parse(call.arguments);
          }
          if (!text && calls.size === 0) throw failure('模型未返回文本或工具调用。', false);
          return { ...(text ? { text } : {}), ...(calls.size ? { tool_calls: [...calls.values()] } : {}) };
        } catch (error) {
          if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
          if (controller.signal.aborted) throw failure('模型调用超时。', true);
          const retryable = error instanceof Error && 'retryable' in error
            ? error.retryable === true : error instanceof TypeError;
          const safeError = error instanceof Error && 'retryable' in error
            ? error : failure(error instanceof SyntaxError ? '模型返回了无效 JSON。' : '模型请求或响应处理失败。', retryable);
          if (!retryable || attempt >= retries) throw safeError;
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(wait);
              reject(failure('模型调用超时。', true));
            };
            const wait = setTimeout(() => {
              controller.signal.removeEventListener('abort', abort);
              resolve();
            }, Math.min(500 * 2 ** attempt, timeout));
            controller.signal.addEventListener('abort', abort, { once: true });
            if (controller.signal.aborted) abort();
          });
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async callOpenAI(messages: ModelMessage[], tools: Tool[], signal: AbortSignal): Promise<Response> {
    const options = this.options;
    const responses = options.protocol === 'Response';
    const body: Record<string, unknown> = { model: options.model, stream: options.stream ?? true };
    if (responses) {
      body.input = messages.flatMap((message): Record<string, unknown>[] => {
        if (message.role === 'tool') {
          return [{ type: 'function_call_output', call_id: message.tool_call_id, output: message.content ?? '' }];
        }
        const items: Record<string, unknown>[] = [];
        if (message.content !== null) items.push({ role: message.role, content: message.content });
        for (const call of message.tool_calls ?? []) {
          items.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
        }
        return items;
      });
      if (tools.length) body.tools = tools.map((tool) => ({ type: 'function', ...tool }));
    } else {
      body.messages = messages;
      if (tools.length) body.tools = tools.map((tool) => ({ type: 'function', function: tool }));
    }
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.top_p !== undefined) body.top_p = options.top_p;
    if (options.max_tokens !== undefined) body[responses ? 'max_output_tokens' : 'max_tokens'] = options.max_tokens;
    return fetch(`${options.base_url.replace(/\/+$/, '')}/${responses ? 'responses' : 'chat/completions'}`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.api_key}` },
      body: JSON.stringify(body),
    });
  }

  private async callAnthropic(messages: ModelMessage[], tools: Tool[], signal: AbortSignal): Promise<Response> {
    const options = this.options;
    const system: string[] = [];
    const converted: Array<{ role: 'user' | 'assistant'; content: Record<string, unknown>[] }> = [];
    for (const message of messages) {
      if (message.role === 'system') {
        if (message.content) system.push(message.content);
        continue;
      }
      const role = message.role === 'assistant' ? 'assistant' : 'user';
      const content: Record<string, unknown>[] = [];
      if (message.role === 'tool') {
        content.push({ type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content ?? '' });
      } else {
        if (message.content) content.push({ type: 'text', text: message.content });
        for (const call of message.tool_calls ?? []) {
          content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments) });
        }
      }
      const previous = converted.at(-1);
      if (previous?.role === role) previous.content.push(...content);
      else converted.push({ role, content });
    }
    const body: Record<string, unknown> = {
      model: options.model, messages: converted, max_tokens: options.max_tokens ?? 1024,
      stream: options.stream ?? true,
    };
    if (system.length) body.system = system.join('\n\n');
    if (tools.length) body.tools = tools.map(({ parameters, ...tool }) => ({ ...tool, input_schema: parameters }));
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.top_p !== undefined) body.top_p = options.top_p;
    return fetch(`${options.base_url.replace(/\/+$/, '')}/messages`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': options.api_key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
  }
}
