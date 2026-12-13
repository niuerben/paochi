import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobSchema, taskSchema, toolSpecs } from '@paochi/contracts';
import { SqliteStore } from '../../infrastructure/src/store.js';
import { AgentRuntime, SearchAgent } from '../src/runtime.js';
import { getJobs, ToolRegistry } from '../src/tools.js';

describe('get_jobs', () => {
  let store: SqliteStore;
  let tools: ToolRegistry;
  const task = taskSchema.parse({ id: randomUUID(), version: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    sessionId: randomUUID(), type: 'SEARCH_JOB', subject: { kind: 'conversation', id: 'test', version: 0 },
    reason: 'test', payload: {}, dedupeKey: 'test', status: 'QUEUED', generation: 0, attempts: 0 });
  const job = (overrides: Record<string, unknown> = {}) => jobSchema.parse({
    id: randomUUID(), version: 1, createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', title: '物流运营', company: '京东',
    detailUrl: 'https://campus.jd.com/#/details?id=4864', locations: ['广州市'],
    salary: { status: 'known', value: '面议' }, text: '岗'.repeat(600), contentHash: randomUUID(), ...overrides,
  });
  const execute = (input: unknown) => tools.execute({ id: 'query', name: 'get_jobs', input }, task);

  beforeEach(() => {
    store = new SqliteStore(':memory:');
    tools = new ToolRegistry();
    tools.registryTool({ name: 'get_jobs', ...toolSpecs.get_jobs,
      execute: input => getJobs(input, store) });
  });
  afterEach(() => store?.close());

  it('returns filtered summaries with the tool limit and known salary', async () => {
    await store.upsertJob(job());
    await store.upsertJob(job());
    await store.upsertJob(job({ company: '阿里巴巴' }));
    const result = toolSpecs.get_jobs.output.parse(await execute({ company: '京东', location: '广州', limit: 1 }));
    expect(result.total).toBe(1);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({ company: '京东', salary: '面议', snippet: '岗'.repeat(500),
      detailUrl: 'https://campus.jd.com/#/details?id=4864' });
    expect(result.jobs[0].text).toBeUndefined();
  });

  it('returns closed job details by ID and retains missing links and unknown salary', async () => {
    const value = job({ detailUrl: undefined, salary: { status: 'unknown' }, status: 'CLOSED' });
    await store.upsertJob(value);
    const result = toolSpecs.get_jobs.output.parse(await execute({ id: value.id }));
    expect(result.total).toBe(1);
    expect(result.jobs[0]).toMatchObject({ id: value.id, detailUrl: '', text: '岗'.repeat(600), status: 'CLOSED' });
    expect(result.jobs[0].salary).toBeUndefined();
    expect(await execute({})).toEqual({ total: 0, jobs: [] });
    expect(await execute({ id: randomUUID() })).toEqual({ total: 0, jobs: [] });
  });

  it('uses the existing validation failure envelope', async () => {
    expect(await execute({ limit: 21 })).toMatchObject({ ok: false, error: { code: 'TOOL_VALIDATION_FAILED' } });
    expect(await execute({ id: 'invalid' })).toMatchObject({ ok: false, error: { code: 'TOOL_VALIDATION_FAILED' } });
  });

  it('registers a working read tool in AgentRuntime only with an injected store', async () => {
    const value = job();
    await store.upsertJob(value);
    const model = { callModel: async () => { throw new Error('MODEL_NOT_USED'); } };
    const agent = new AgentRuntime({ store, jobStore: store, model });
    const registry = (agent as unknown as { deps: { tools: ToolRegistry } }).deps.tools;
    const result = toolSpecs.get_jobs.output.parse(await registry.execute({ id: 'read', name: 'get_jobs',
      input: { id: value.id } }, task));
    expect(result.jobs[0].id).toBe(value.id);
    const withoutStore = new AgentRuntime({ store, model });
    const definitions = (withoutStore as unknown as { deps: { tools?: ToolRegistry } }).deps.tools?.getDefinitions() ?? [];
    expect(definitions).not.toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'get_jobs' }) }));
    const supplied = new ToolRegistry();
    new AgentRuntime({ store, jobStore: store, tools: supplied, model });
    expect(supplied.getDefinitions()).toEqual([]);
  });
});

describe('SearchAgent default tools', () => {
  let store: SqliteStore;
  beforeEach(() => { store = new SqliteStore(':memory:'); });
  afterEach(() => store?.close());

  it.each([false, true])('registers exactly three search tools with jobStore=%s', (withJobStore) => {
    const model = { callModel: async () => { throw new Error('MODEL_NOT_USED'); } };
    const agent = new SearchAgent({ store, model, ...(withJobStore ? { jobStore: store } : {}) });
    const registry = (agent as unknown as { deps: { tools: ToolRegistry } }).deps.tools;
    const definitions = registry.getDefinitions() as { function: { name: string } }[];
    expect(definitions.map(definition => definition.function.name)).toEqual(['webSearch', 'getJobPage', 'exportJobs']);
  });

  it('does not advertise get_jobs in its system prompt', () => {
    const model = { callModel: async () => { throw new Error('MODEL_NOT_USED'); } };
    const agent = new SearchAgent({ store, jobStore: store, model });
    expect((agent as unknown as { systemPrompt: string }).systemPrompt).not.toContain('get_jobs');
  });
});
