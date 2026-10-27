/**
 * 大模型配置参数契约
 */
export interface ModelPortOptions {
  protocol: 'Response' | 'Chat-Completetions' | 'Anthropic Messeages';
  base_url: string;
  api_key: string;
  model: string;
  timeout?: number;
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
    messages: unknown[];
    tools?: unknown[];
  }): Promise<{
    text?: string;
    tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  }>;
}
