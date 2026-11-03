/**
 * 大模型配置参数契约
 */
export interface ModelPortOptions {
  protocol: 'Response' | 'Chat-Completetions' | 'Anthropic Messeages';
  base_url: string;
  api_key: string;
  model: string;
  /** 整次调用的总时限，包含内部重试与退避，默认 90000ms。 */
  timeout?: number;
  /** 每次 HTTP 尝试等待第一段非空正文的时限，默认 60000ms。 */
  firstByteTimeoutMs?: number;
  /** 正文相邻非空数据块的空闲时限，默认 30000ms。 */
  idleTimeoutMs?: number;
  max_retries?: number;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stream?: boolean;
}

/**
 * 大模型调用抽象端口契约
 */
export interface ModelPort {
  new (options: ModelPortOptions): ModelPort;

  callModel(params: {
    signal?: AbortSignal;
    messages: unknown[];
    tools?: unknown[];
  }): Promise<{
    text?: string;
    tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  }>;
}

/** 失败 Error.diagnostic 的安全元数据；不含请求/响应正文。 */
export interface ModelFailureDiagnostic {
  reason: 'TOTAL_TIMEOUT' | 'FIRST_BYTE_TIMEOUT' | 'IDLE_TIMEOUT' | 'CANCELLED'
    | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'PARSE_ERROR' | 'RESPONSE_ERROR';
  attempt: number;
  elapsedMs: number;
  attemptElapsedMs: number;
  firstByteMs?: number;
  lastReceiveAgoMs?: number;
  receivedBytes: number;
  textCharacters: number;
  reasoningCharacters?: number;
  toolArgumentCharacters: number;
  httpStatus?: number;
  errorName?: string;
  errorCode?: string;
}
