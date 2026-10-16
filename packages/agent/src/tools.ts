import { z } from 'zod';
import {
  registryToolInputSchema, toolFailureSchema,
  type RegistryToolInput, type ToolRegistryPort, type Task,
} from '@paochi/contracts';

export class ToolRegistry implements ToolRegistryPort {
  private readonly tools = new Map<string, RegistryToolInput>();

  registryTool(input: RegistryToolInput): void {
    const tool = registryToolInputSchema.parse(input);
    if (this.tools.has(tool.name)) throw new Error('TOOL_ALREADY_REGISTERED');
    this.tools.set(tool.name, tool);
  }

  getDefinitions(): unknown[] {
    return [...this.tools.values()].map((tool) => ({
      type: 'function',
      function: {
        name: tool.name, description: tool.description,
        parameters: { ...z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }), type: 'object' },
      },
    }));
  }

  async execute(call: { id: string; name: string; input: unknown }, task: Task): Promise<unknown> {
    const tool = this.tools.get(call.name);
    if (!tool) throw new Error('TOOL_NOT_ALLOWED');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const input = tool.input.parse(call.input);
      const output = await Promise.race([
        tool.execute(input, task),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('TOOL_TIMEOUT')),
            call.name === 'getJobPage' || call.name === 'read_public_source' ? 15_000 : 5_000);
        }),
      ]);
      const failure = toolFailureSchema.safeParse(output);
      return failure.success ? failure.data : tool.output.parse(output);
    } catch (error) {
      return toolFailureSchema.parse({
        ok: false,
        error: {
          code: error instanceof z.ZodError ? 'TOOL_VALIDATION_FAILED'
            : error instanceof Error && error.message === 'TOOL_TIMEOUT' ? 'TOOL_TIMEOUT' : 'TOOL_FAILED',
          message: error instanceof Error ? error.message : '工具调用失败。',
        },
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
