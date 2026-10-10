import type { Task } from './runtime.js';

/** 工具注册与执行端口契约 */
export interface ToolRegistryPort {
  getDefinitions(workflow: string): unknown[];
  execute(call: { id: string; name: string; input: unknown }, task: Task): Promise<unknown>;
}
