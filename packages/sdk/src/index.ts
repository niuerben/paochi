import type { ApiResult, Subject } from '../../contracts/src/common/index.js';
import { stateSchema, type State } from '../../contracts/src/api/index.js';
export type { State };
export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export class PaochiClient {
  constructor(
    readonly base = '',
    private token = '',
  ) {}
  setToken(token: string) {
    this.token = token;
  }
  async request<T>(path: string, body?: unknown, options?: { signal?: AbortSignal }): Promise<T> {
    let r: Response;
    try {
      r = await fetch(`${this.base}/api/v1/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options?.signal,
      });
    } catch (error) {
      if (options?.signal?.aborted)
        throw new ApiError('CONNECTION_TIMEOUT', '连接服务超时，请重试');
      throw new ApiError('CONNECTION_FAILED', '无法连接服务，请确认服务已启动');
    }
    if (!r.headers.get('content-type')?.includes('application/json'))
      throw new ApiError(
        'CONNECTION_FAILED',
        `服务未返回有效响应（HTTP ${r.status}），请检查后端启动状态`,
      );
    const response = (await r.json()) as ApiResult<T>;
    if (!response.ok) throw new ApiError(response.error.code, response.error.message);
    return response.data;
  }
  command<T = unknown>(
    path: string,
    input: unknown = {},
    expectedVersion?: number,
    operationId = crypto.randomUUID(),
  ) {
    return this.request<T>(path, { operationId, input, expectedVersion });
  }
  async state() {
    return stateSchema.parse(await this.request<State>('system/state'));
  }
  message(text: string, subject?: Subject) {
    return this.command('sessions/messages', { text, subject });
  }
  async subscribeRun(
    runId: string,
    signal: AbortSignal,
    onEvent: (data: Record<string, unknown>) => void,
  ) {
    const response = await fetch(`${this.base}/api/v1/runs/${runId}/events`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
    });
    if (!response.ok) throw new Error('无法订阅执行');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const line = frame.split('\n').find((l) => l.startsWith('data:'));
        if (line) onEvent(JSON.parse(line.slice(5)) as Record<string, unknown>);
      }
    }
  }
}
