/** 大模型调用抽象端口契约 */
export interface ModelPort {
  callModel(params: {
    messages: unknown[];
    tools?: unknown[];
  }): Promise<{
    text?: string;
    tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  }>;
}
