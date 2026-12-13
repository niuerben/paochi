import { z } from 'zod';
export { webSearch, getJobPage, exportJobs, getJobIdentity, releaseTaskPages } from '../../infrastructure/src/browser.js';
import {
  registryToolInputSchema, toolFailureSchema, toolSpecs, jobQuerySchema,
  type RegistryToolInput, type ToolRegistryPort, type Task, type JobStorePort,
} from '@paochi/contracts';

export async function getJobs(input: unknown, store: JobStorePort): Promise<z.infer<typeof toolSpecs.get_jobs.output>> {
  const query = toolSpecs.get_jobs.input.parse(input);
  const found = query.id ? await store.getJobById(query.id) : undefined;
  const jobs = query.id ? found ? [found] : [] : await store.recallJobs(jobQuerySchema.parse(query));
  return toolSpecs.get_jobs.output.parse({ total: jobs.length, jobs: jobs.map(job => ({
    id: job.id, company: job.company, title: job.title, detailUrl: job.detailUrl ?? '',
    applyUrl: job.applyUrl, locations: job.locations,
    salary: job.salary?.status === 'known' ? job.salary.value : undefined,
    status: job.status, snippet: job.text.slice(0, 500), text: query.id ? job.text : undefined,
  })) });
}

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
      const pageInput = call.name === 'getJobPage'
        ? input as { action: string; timeoutMs?: number } : undefined;
      const timeoutMs = pageInput
        ? pageInput.action === 'OPEN' ? (pageInput.timeoutMs ?? 30_000) + 5_000 : 35_000
        : call.name === 'webSearch' ? 16_000 : 5_000;
      const output = await Promise.race([
        tool.execute(input, task),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('TOOL_TIMEOUT')),
            timeoutMs);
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
