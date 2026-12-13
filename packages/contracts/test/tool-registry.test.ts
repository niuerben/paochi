import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  registryToolInputSchema,
  type ToolRegistryPort,
} from '../src/agent/tools.js';
import type { Task } from '../src/agent/runtime.js';

describe('ToolRegistry: registryToolInputSchema 严格入参设防测试集', () => {
  const dummyTask = {
    id: crypto.randomUUID(),
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sessionId: crypto.randomUUID(),
    type: 'MAIN' as const,
    subject: { kind: 'conversation' as const, id: crypto.randomUUID(), version: 0 },
    reason: '测试任务',
    payload: {},
    dedupeKey: 'dedupe-key',
    status: 'RUNNING' as const,
    generation: 1,
    attempts: 0,
  };

  const validTool = {
    name: 'custom_search',
    description: '执行结构化搜索',
    input: z.object({ keyword: z.string().min(1) }),
    output: z.object({ total: z.number().int() }),
    write: false,
    execute: async (input: unknown, _task: Task) => {
      const parsed = z.object({ keyword: z.string().min(1) }).parse(input);
      return { total: parsed.keyword.length };
    },
  };

  it('TC-REG-01: 合法工具规范完整解析', () => {
    const res = registryToolInputSchema.safeParse(validTool);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.name).toBe('custom_search');
      expect(res.data.description).toBe('执行结构化搜索');
      expect(res.data.write).toBe(false);
      expect(typeof res.data.execute).toBe('function');
    }
  });

  it('TC-REG-02: 拒绝非法或空名称 (name)', () => {
    expect(registryToolInputSchema.safeParse({ ...validTool, name: '' }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, name: undefined }).success).toBe(false);
  });

  it('TC-REG-03: 拒绝非法或空描述 (description)', () => {
    expect(registryToolInputSchema.safeParse({ ...validTool, description: '' }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, description: undefined }).success).toBe(false);
  });

  it('TC-REG-04: 拒绝非对象 input / output Schema', () => {
    expect(registryToolInputSchema.safeParse({ ...validTool, input: null }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, input: 'invalid_schema' }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, output: 12345 }).success).toBe(false);
  });

  it('TC-REG-05: 严格要求布尔型 write 标志', () => {
    expect(registryToolInputSchema.safeParse({ ...validTool, write: 'true' }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, write: 1 }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, write: undefined }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, write: true }).success).toBe(true);
  });

  it('TC-REG-06: 拒绝非函数 execute 执行器', () => {
    expect(registryToolInputSchema.safeParse({ ...validTool, execute: 'not_a_function' }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, execute: {} }).success).toBe(false);
    expect(registryToolInputSchema.safeParse({ ...validTool, execute: null }).success).toBe(false);
  });

  it('TC-REG-07: ToolRegistryPort.registryTool 契约挂载与执行验证', async () => {
    const registered: Record<string, typeof validTool> = {};

    const registry: ToolRegistryPort = {
      registryTool(input) {
        registered[input.name] = input as typeof validTool;
      },
      getDefinitions() {
        return Object.values(registered).map((tool) => ({
          name: tool.name,
          description: tool.description,
        }));
      },
      async execute(call, task) {
        const target = registered[call.name];
        if (!target) throw new Error(`TOOL_NOT_FOUND: ${call.name}`);
        return target.execute(call.input, task);
      },
    };

    registry.registryTool(validTool);
    expect(registry.getDefinitions()).toEqual([
      { name: 'custom_search', description: '执行结构化搜索' },
    ]);

    const result = await registry.execute(
      { id: 'call-1', name: 'custom_search', input: { keyword: 'Antigravity' } },
      dummyTask,
    );
    expect(result).toEqual({ total: 11 });
  });
});
