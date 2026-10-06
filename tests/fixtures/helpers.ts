import { randomUUID } from 'node:crypto';
import { SqliteStore } from '../../packages/infrastructure/src/sqlite/repositories/store.js';
import { CareerService, meta } from '../../packages/application/src/services/career.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import type { ModelPort, ModelResult } from '../../packages/application/src/ports/model.js';
import type { SourcePort } from '../../packages/application/src/ports/source.js';
export const source: SourcePort = {
  scan: async () => [],
  read: async () => ({
    text: 'Test fixture JD',
    url: 'https://example.com/job',
    fetchedAt: new Date().toISOString(),
  }),
};
export function fixture(path = ':memory:') {
  const store = new SqliteStore(path);
  const service = new CareerService(store);
  const evidence = store.put('evidence', {
    ...meta(),
    source: 'PROFILE_TEXT',
    text: '测试用虚构资料：TypeScript 项目与 SQLite 经验',
    scope: 'LONG_TERM',
    revoked: false,
  });
  store.put('profile', { ...service.profile(), text: evidence.text }, '');
  const job = service.upsertJob({
    title: 'TypeScript Engineer',
    company: 'Test fixture',
    text: 'TypeScript and SQLite. Location unknown.',
    sourceId: 'manual',
    sourceKey: 'fixture',
  });
  const tools = new ToolRegistry(service, source);
  return { store, service, evidence, job, tools };
}
export const command = (input: unknown = {}, expectedVersion?: number) => ({
  operationId: randomUUID(),
  input,
  expectedVersion,
});
export function model(...outputs: ModelResult[]): ModelPort {
  return {
    configured: true,
    complete: async () => {
      const result = outputs.shift();
      if (!result) throw new Error('No fixture model result');
      return result;
    },
  };
}
export function result(
  content: string,
  call?: { name: string; input: unknown; id?: string },
): ModelResult {
  return {
    message: {
      role: 'assistant',
      content,
      ...(call
        ? {
            tool_calls: [
              {
                id: call.id ?? 'fixture-call',
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.input) },
              },
            ],
          }
        : {}),
    },
    model: 'fixture',
    inputTokens: 20,
    outputTokens: 10,
  };
}
export function runtime(f: ReturnType<typeof fixture>, m: ModelPort) {
  return new AgentRuntime(f.service, m, f.tools, () => {});
}
export function opportunity(f: ReturnType<typeof fixture>) {
  return f.store.put('opportunity', {
    ...meta(),
    jobId: f.job.id,
    jobVersion: f.job.version,
    profileVersion: f.service.profile().version,
    assessment: {
      value: 'HIGH',
      summary: '测试机会',
      reasons: ['测试依据'],
      gaps: [],
      unknowns: ['地点未知'],
      evidenceIds: [f.evidence.id],
    },
    interest: 'UNKNOWN',
    handling: 'NEW',
  });
}
