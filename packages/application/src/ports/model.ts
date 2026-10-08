import type { ModelMessage } from '../../../contracts/src/domain/runtime.js';
export type ModelEvent = { type: string; [key: string]: unknown };
export interface ModelInput {
  maxOutputTokens?: number;
  messages: ModelMessage[];
  system: string;
  runId: string;
  sessionId: string;
  signal: AbortSignal;
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
  onEvent: (event: ModelEvent) => void;
}
export interface ModelResult {
  finishReason?: string | null;
  streamCompleted?: boolean;
  message: ModelMessage;
  inputTokens: number;
  outputTokens: number;
  model: string;
}
export interface ModelPort {
  configured: boolean;
  complete(input: ModelInput): Promise<ModelResult>;
}
