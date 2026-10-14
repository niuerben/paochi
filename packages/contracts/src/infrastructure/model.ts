export interface ModelPort {
  new (options: {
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
  }): ModelPort;

  callModel(params: {
    messages: unknown[];
    tools?: unknown[];
  }): Promise<{
    text?: string;
    tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  }>;
}
