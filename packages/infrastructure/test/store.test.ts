import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkpointSchema, jobBatchSchema, jobExportSchema, taskSchema, toolExecutionSchema,
  type Checkpoint, type Task,
  type InterviewCampaign,
} from '@paochi/contracts';
import { AgentRuntime } from '../../agent/src/runtime.js';
import { SqliteRuntimeStore } from '../src/store.js';
import { exportJobs } from '../src/browser.js';

const meta = () => ({ id: randomUUID(), version: 1,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
const taskFixture = (overrides: Partial<Task> = {}) => taskSchema.parse({
  ...meta(), sessionId: randomUUID(), type: 'MAIN', subject: { kind: 'conversation', id: 'test', version: 0 },
  reason: 'test', payload: {}, dedupeKey: randomUUID(), status: 'QUEUED',
  generation: 0, attempts: 0, ...overrides,
});
const checkpointFixture = (taskId: string, runId: string, overrides: Partial<Checkpoint> = {}) =>
  checkpointSchema.parse({ ...meta(), taskId, runId, messages: [], context: '{}',
    profileVersion: 0, phase: 'MODEL', modelCalls: 3, toolCalls: 2, pendingCalls: [], ...overrides });

describe('SqliteRuntimeStore', () => {
  let directory: string;
  let path: string;
  let store: SqliteRuntimeStore;
  let sql: DatabaseSync;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'paochi-store-'));
    path = join(directory, 'app.sqlite');
    store = new SqliteRuntimeStore(path);
    sql = new DatabaseSync(path);
  });
  afterEach(() => {
    vi.useRealTimers();
    sql?.close();
    store?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  const rows = () => sql.prepare('SELECT kind, id, version, payload FROM runtime_records UNION ALL SELECT kind, id, version, payload FROM collection_batches ORDER BY kind, id').all();

  it('persists claims and checkpoints across restart using WAL, without losing counters', async () => {
    expect(sql.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
    const task = taskFixture();
    await store.seedTask(task);
    const claimed = await store.claimTask(task.id, 30_000);
    expect(claimed.task).toMatchObject({ status: 'RUNNING', generation: 1, attempts: 1,
      lastRunId: claimed.run.id, version: 2 });
    expect(claimed.run).toMatchObject({ taskId: task.id, sessionId: task.sessionId,
      generation: 1, modelCalls: 0, toolCalls: 0 });
    const checkpoint = checkpointFixture(task.id, claimed.run.id);
    await store.saveCheckpoint(checkpoint);
    store.close();
    store = new SqliteRuntimeStore(path);
    expect(await store.getLatestCheckpoint(task.id)).toEqual(checkpoint);
    expect(await store.getTask(task.id)).toMatchObject({ checkpointId: checkpoint.id, attempts: 1 });
    expect(await store.getLatestRun(task.id)).toEqual(await store.getRun(claimed.run.id));
    expect(await store.getTask(randomUUID())).toBeUndefined();
    expect(await store.getRun(randomUUID())).toBeUndefined();
    expect(await store.getLatestRun(randomUUID())).toBeUndefined();
    expect(await store.getLatestCheckpoint(randomUUID())).toBeUndefined();
  });

  it('rejects competing claims, nonqueued tasks and duplicate seeding without mutation', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    const peer = new SqliteRuntimeStore(path);
    try {
      const results = await Promise.allSettled([store.claimTask(task.id, 1000), peer.claimTask(task.id, 1000)]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
      const before = rows();
      await expect(store.seedTask(task)).rejects.toThrow();
      expect(rows()).toEqual(before);
    } finally { peer.close(); }
    for (const status of ['WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const) {
      const other = taskFixture({ status });
      await store.seedTask(other);
      await expect(store.claimTask(other.id, 1000)).rejects.toThrow();
    }
    await expect(store.claimTask(randomUUID(), 1000)).rejects.toThrow();
  });

  it('renews after expiry but rejects superseded ownership and stale generation writes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T00:00:00Z'));
    const task = taskFixture();
    await store.seedTask(task);
    const first = await store.claimTask(task.id, 1000);
    vi.setSystemTime(new Date('2026-10-27T00:00:02Z'));
    await store.renewLease(task.id, first.run.id, 5000);
    expect((await store.getTask(task.id))?.leaseUntil).toBe('2026-10-27T00:00:07.000Z');
    await store.commitTask(task.id, first.run.id, 'QUEUED', { expectedGeneration: 1 });
    const second = await store.claimTask(task.id, 1000);
    expect(second.run).toMatchObject({ parentRunId: first.run.id, generation: 2 });
    const before = rows();
    await expect(store.renewLease(task.id, first.run.id, 1000)).rejects.toThrow();
    await expect(store.saveCheckpoint(checkpointFixture(task.id, first.run.id))).rejects.toThrow();
    await expect(store.commitTask(task.id, first.run.id, 'SUCCEEDED')).rejects.toThrow();
    await expect(store.commitTask(task.id, second.run.id, 'SUCCEEDED', { expectedGeneration: 1 })).rejects.toThrow();
    expect(rows()).toEqual(before);
  });

  it('atomically commits checkpoint, statuses, counters and lease release', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    const { run } = await store.claimTask(task.id, 1000);
    const checkpoint = checkpointFixture(task.id, run.id, { phase: 'DONE' });
    await store.commitTask(task.id, run.id, 'SUCCEEDED', { checkpoint, expectedGeneration: 1,
      runUpdates: { modelCalls: 3, toolCalls: 2 } });
    expect(await store.getTask(task.id)).toMatchObject({ status: 'SUCCEEDED', checkpointId: checkpoint.id });
    expect((await store.getTask(task.id))?.leaseUntil).toBeUndefined();
    expect(await store.getRun(run.id)).toMatchObject({ modelCalls: 3, toolCalls: 2 });
    expect((await store.getRun(run.id))?.finishedAt).toBeDefined();
    expect(await store.getLatestCheckpoint(task.id)).toEqual(checkpoint);
  });

  it('atomically takes over an expired RUNNING task and fences its previous owner', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T00:00:00Z'));
    const task = taskFixture();
    await store.seedTask(task);
    const first = await store.claimTask(task.id, 1000);
    const checkpoint = checkpointFixture(task.id, first.run.id);
    await store.saveCheckpoint(checkpoint);
    vi.setSystemTime(new Date('2026-10-27T00:00:02Z'));
    const before = rows();
    sql.exec("CREATE TRIGGER fail_takeover BEFORE UPDATE ON runtime_records WHEN NEW.kind = 'task' BEGIN SELECT RAISE(ABORT, 'takeover failure'); END");
    await expect(store.claimTask(task.id, 5000)).rejects.toThrow('takeover failure');
    expect(rows()).toEqual(before);
    sql.exec('DROP TRIGGER fail_takeover');
    store.close();
    store = new SqliteRuntimeStore(path);
    const second = await store.claimTask(task.id, 5000);
    expect(second.task).toMatchObject({ generation: 2, attempts: 2, checkpointId: checkpoint.id });
    expect(second.run).toMatchObject({ parentRunId: first.run.id, generation: 2 });
    expect(await store.getRun(first.run.id)).toMatchObject({
      finishedAt: '2026-10-27T00:00:02.000Z' });
    expect(await store.getLatestCheckpoint(task.id)).toEqual(checkpoint);
    await expect(store.renewLease(task.id, first.run.id, 1000)).rejects.toThrow();
    await expect(store.saveCheckpoint(checkpoint)).rejects.toThrow();
    await expect(store.commitTask(task.id, first.run.id, 'FAILED')).rejects.toThrow();
    await store.saveCheckpoint({ ...checkpoint, runId: second.run.id, modelCalls: 0, toolCalls: 0 });
    expect((await store.getLatestCheckpoint(task.id))?.runId).toBe(second.run.id);
  });

  it.each(['claim', 'checkpoint', 'commit'] as const)('rolls back every write on %s failure', async (operation) => {
    const task = taskFixture();
    await store.seedTask(task);
    const claimed = operation === 'claim' ? undefined : await store.claimTask(task.id, 1000);
    const before = rows();
    // Fail the final task update, after run/checkpoint writes have already executed.
    sql.exec("CREATE TRIGGER fail_task BEFORE UPDATE ON runtime_records WHEN NEW.kind = 'task' BEGIN SELECT RAISE(ABORT, 'injected'); END");
    const action = operation === 'claim' ? store.claimTask(task.id, 1000)
      : operation === 'checkpoint' ? store.saveCheckpoint(checkpointFixture(task.id, claimed!.run.id))
      : store.commitTask(task.id, claimed!.run.id, 'FAILED', {
        checkpoint: checkpointFixture(task.id, claimed!.run.id), error: 'failure',
        runUpdates: { modelCalls: 9, toolCalls: 4 }, expectedGeneration: 1,
      });
    await expect(action).rejects.toThrow('injected');
    expect(rows()).toEqual(before);
    sql.exec('DROP TRIGGER fail_task');
    if (claimed) await store.renewLease(task.id, claimed.run.id, 1000);
    else await store.claimTask(task.id, 1000);
  });

  it('rejects cross-task checkpoints without altering either task', async () => {
    const a = taskFixture();
    const b = taskFixture();
    await store.seedTask(a);
    await store.seedTask(b);
    const first = await store.claimTask(a.id, 1000);
    const second = await store.claimTask(b.id, 1000);
    const checkpoint = checkpointFixture(b.id, second.run.id);
    await store.saveCheckpoint(checkpoint);
    const before = rows();
    await expect(store.saveCheckpoint({ ...checkpoint, taskId: a.id, runId: first.run.id })).rejects.toThrow();
    await expect(store.commitTask(a.id, first.run.id, 'SUCCEEDED', { checkpoint })).rejects.toThrow();
    expect(rows()).toEqual(before);
  });

  it('keeps receipts immutable and idempotent by task and call across restart', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    const receipt = toolExecutionSchema.parse({ ...meta(), taskId: task.id, callId: 'call',
      name: 'tool', inputHash: 'hash', result: { a: 1, b: 2 } });
    await store.saveToolExecution(receipt);
    await store.saveToolExecution({ ...receipt, ...meta(), result: { b: 2, a: 1 } });
    for (const change of [{ inputHash: 'other' }, { name: 'other' }, { result: { a: 9 } }]) {
      await expect(store.saveToolExecution({ ...receipt, ...change })).rejects.toThrow();
    }
    store.close();
    store = new SqliteRuntimeStore(path);
    expect(await store.getToolExecution(task.id, 'call')).toEqual(receipt);
    expect(await store.getToolExecution(randomUUID(), 'call')).toBeUndefined();
    const other = taskFixture();
    await store.seedTask(other);
    await store.saveToolExecution({ ...receipt, ...meta(), taskId: other.id, result: 'other' });
    expect((await store.getToolExecution(other.id, 'call'))?.result).toBe('other');
  });

  it('rejects a superseded writer for batches, export journals and tool receipts', async () => {
    vi.useFakeTimers();
    const task = taskFixture(); await store.seedTask(task);
    const old = await store.claimTask(task.id, 1000);
    const writer = { runId: old.run.id, generation: old.run.generation };
    vi.advanceTimersByTime(1001); await store.claimTask(task.id, 30_000);
    const before = rows();
    await expect(store.saveJobBatch(jobBatchSchema.parse({ ...meta(), taskId: task.id, sourceUrl: 'https://example.com/jobs',
      company: 'Example', jobs: [], matchedCount: 0, rejectedCount: 0, errors: [] }), writer)).rejects.toThrow('CONCURRENT_GENERATION_CONFLICT');
    await expect(store.saveToolExecution(toolExecutionSchema.parse({ ...meta(), taskId: task.id, callId: 'late', name: 'EXTRACT',
      inputHash: 'hash', result: {} }), writer)).rejects.toThrow('CONCURRENT_GENERATION_CONFLICT');
    await expect(store.saveJobExport({ filePath: join(directory, 'late.csv'), taskId: task.id, company: 'Example',
      digest: 'a'.repeat(64), identities: [], status: 'PREPARED' }, writer)).rejects.toThrow('CONCURRENT_GENERATION_CONFLICT');
    expect(rows()).toEqual(before);
  });

  it('stores immutable task-bound batches and filters by task and company', async () => {
    const task = taskFixture();
    const other = taskFixture();
    await store.seedTask(task);
    await store.seedTask(other);
    await store.claimTask(task.id, 30_000);
    await store.claimTask(other.id, 30_000);
    const batch = jobBatchSchema.parse({ ...meta(), taskId: task.id, sourceUrl: 'https://example.com/jobs',
      company: 'Example', jobs: [{ platformJobId: 'job-1', title: 'Engineer', company: 'Example' }],
      matchedCount: 1, rejectedCount: 0, errors: [] });
    await store.saveJobBatch(batch);
    await store.saveJobBatch(batch);
    await expect(store.saveJobBatch({ ...batch, jobs: [] })).rejects.toThrow();
    await expect(store.saveJobBatch({ ...batch, taskId: other.id })).rejects.toThrow();
    await store.saveJobBatch({ ...batch, ...meta(), taskId: other.id });
    store.close();
    store = new SqliteRuntimeStore(path);
    expect(await store.getJobBatch(task.id, batch.id)).toEqual(batch);
    expect(await store.getJobBatch(other.id, batch.id)).toBeUndefined();
    expect(await store.getJobBatches(task.id, 'Example')).toEqual([batch]);
    expect(await store.getJobBatches(task.id, 'Elsewhere')).toEqual([]);
  });

  it('rejects batch writes for missing, queued, expired or finished tasks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T00:00:00Z'));
    const task = taskFixture();
    const batch = jobBatchSchema.parse({ ...meta(), taskId: task.id, sourceUrl: 'https://example.com/jobs',
      company: 'Example', jobs: [], matchedCount: 0, rejectedCount: 0, errors: [] });
    await expect(store.saveJobBatch(batch)).rejects.toThrow();
    await store.seedTask(task);
    await expect(store.saveJobBatch(batch)).rejects.toThrow();
    const { run } = await store.claimTask(task.id, 1000);
    vi.setSystemTime(new Date('2026-10-27T00:00:02Z'));
    await expect(store.saveJobBatch(batch)).rejects.toThrow();
    await store.renewLease(task.id, run.id, 5000);
    await store.saveJobBatch(batch);
    await store.commitTask(task.id, run.id, 'SUCCEEDED');
    await expect(store.saveJobBatch({ ...batch, ...meta() })).rejects.toThrow();
    expect(await store.getJobBatches(task.id, 'Example')).toEqual([batch]);
  });

  it('persists PREPARED and COMMITTED exports with old/new recovery data across restarts', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    await store.claimTask(task.id, 30_000);
    const filePath = join(directory, 'jobs.csv');
    expect(await store.getJobExport(filePath)).toBeUndefined();
    const prepared = jobExportSchema.parse({ filePath, taskId: task.id, company: 'Example',
      digest: 'a'.repeat(64), identities: ['job-1', 'job-2'],
      previousDigest: 'b'.repeat(64), previousIdentities: ['job-1'], status: 'PREPARED' });
    await store.saveJobExport(prepared);
    store.close();
    store = new SqliteRuntimeStore(path);
    expect(await store.getJobExport(filePath)).toEqual(prepared);
    const committed = { ...prepared, status: 'COMMITTED' as const };
    await store.saveJobExport(committed);
    store.close();
    store = new SqliteRuntimeStore(path);
    expect(await store.getJobExport(filePath)).toEqual(committed);
    const row = sql.prepare("SELECT payload FROM collection_batches WHERE kind = 'jobExport'").get()!;
    expect(JSON.parse(String(row.payload))).toEqual(committed);
    expect(JSON.parse(String(row.payload))).not.toHaveProperty('id');
    expect(JSON.parse(String(row.payload))).not.toHaveProperty('version');
  });

  it('reserves canonical export paths against different tasks or companies after restart', async () => {
    const task = taskFixture();
    const other = taskFixture();
    await store.seedTask(task);
    await store.seedTask(other);
    await store.claimTask(task.id, 30_000);
    await store.claimTask(other.id, 30_000);
    const filePath = join(directory, 'jobs.csv');
    const record = jobExportSchema.parse({ filePath, taskId: task.id, company: 'Example',
      digest: 'a'.repeat(64), identities: ['job-1'], status: 'PREPARED' });
    await store.saveJobExport(record);
    store.close();
    store = new SqliteRuntimeStore(path);
    const aliases = [relative(process.cwd(), filePath), `${directory}${sep}nested${sep}..${sep}jobs.csv`];
    if (process.platform === 'win32') aliases.push(filePath.toUpperCase(), filePath.replaceAll('\\', '/'));
    const peer = new SqliteRuntimeStore(path);
    try {
      for (const alias of aliases) {
        expect(await peer.getJobExport(alias)).toEqual(record);
        await expect(peer.saveJobExport({ ...record, filePath: alias, taskId: other.id })).rejects.toThrow('JOB_EXPORT_CONFLICT');
        await expect(peer.saveJobExport({ ...record, filePath: alias, company: 'Another' })).rejects.toThrow('JOB_EXPORT_CONFLICT');
      }
      expect(await store.getJobExport(filePath)).toEqual(record);
      const key = process.platform === 'win32' ? resolve(filePath).toLowerCase() : resolve(filePath);
      expect(sql.prepare("SELECT id FROM collection_batches WHERE kind = 'jobExport'").all()).toEqual([{ id: key }]);
    } finally { peer.close(); }
    await store.saveJobExport({ ...record, digest: 'c'.repeat(64), identities: ['job-1', 'job-2'],
      previousDigest: record.digest, previousIdentities: record.identities });
    expect((await store.getJobExport(filePath))?.previousDigest).toBe(record.digest);
  });

  it('rejects export reservations for missing, queued, expired and finished tasks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T00:00:00Z'));
    const task = taskFixture();
    const record = jobExportSchema.parse({ filePath: join(directory, 'jobs.csv'), taskId: task.id,
      company: 'Example', digest: 'a'.repeat(64), identities: [], status: 'PREPARED' });
    await expect(store.saveJobExport(record)).rejects.toThrow('TASK_NOT_FOUND');
    await store.seedTask(task);
    await expect(store.saveJobExport(record)).rejects.toThrow('LEASE_REVOKED');
    const { run } = await store.claimTask(task.id, 1000);
    vi.setSystemTime(new Date('2026-10-27T00:00:02Z'));
    await expect(store.saveJobExport(record)).rejects.toThrow('LEASE_EXPIRED');
    expect(await store.getJobExport(record.filePath)).toBeUndefined();
    await store.renewLease(task.id, run.id, 5000);
    await store.saveJobExport(record);
    await store.commitTask(task.id, run.id, 'SUCCEEDED');
    await expect(store.saveJobExport({ ...record, status: 'COMMITTED' })).rejects.toThrow('LEASE_REVOKED');
    expect(await store.getJobExport(record.filePath)).toEqual(record);
  });

  it('retains the PREPARED export if COMMITTED persistence fails', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    await store.claimTask(task.id, 30_000);
    const record = jobExportSchema.parse({ filePath: join(directory, 'jobs.csv'), taskId: task.id,
      company: 'Example', digest: 'a'.repeat(64), identities: ['job-1'], status: 'PREPARED' });
    await store.saveJobExport(record);
    const before = rows();
    sql.exec("CREATE TRIGGER fail_export BEFORE UPDATE ON collection_batches WHEN NEW.kind = 'jobExport' BEGIN SELECT RAISE(ABORT, 'export failure'); END");
    await expect(store.saveJobExport({ ...record, status: 'COMMITTED' })).rejects.toThrow('export failure');
    expect(rows()).toEqual(before);
    sql.exec('DROP TRIGGER fail_export');
    store.close();
    store = new SqliteRuntimeStore(path);
    expect(await store.getJobExport(record.filePath)).toEqual(record);
    await store.saveJobExport({ ...record, status: 'COMMITTED' });
    expect((await store.getJobExport(record.filePath))?.status).toBe('COMMITTED');
  });

  it('replays a real CSV export after reopening SQLite without adding duplicate jobs', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    await store.claimTask(task.id, 30_000);
    const batch = jobBatchSchema.parse({ ...meta(), taskId: task.id,
      sourceUrl: 'https://example.com/jobs', company: 'Example',
      jobs: [{ platformJobId: 'job-1', title: 'Engineer', company: 'Example',
        url: 'https://example.com/jobs/1' }], matchedCount: 1, rejectedCount: 0, errors: [] });
    await store.saveJobBatch(batch);
    const outputPath = join(directory, 'jobs.csv');
    const input = { batchRefs: [batch.id], outputPath, format: 'csv' as const };
    const first = await exportJobs(input, { taskId: task.id, store });
    expect(first).toMatchObject({ status: 'SUCCESS', count: 1, addedCount: 1, company: 'Example' });
    const content = readFileSync(outputPath);
    expect(content.toString('utf8')).toContain('Engineer');
    const journal = await store.getJobExport(outputPath);
    expect(journal).toMatchObject({ taskId: task.id, company: 'Example', status: 'COMMITTED',
      digest: createHash('sha256').update(content).digest('hex') });
    expect(journal?.identities).toHaveLength(1);
    // Close every connection so replay depends on persisted SQLite and the existing output file.
    sql.close();
    store.close();
    store = new SqliteRuntimeStore(path);
    sql = new DatabaseSync(path);
    expect(await store.getJobExport(outputPath)).toEqual(journal);
    const replay = await exportJobs(input, { taskId: task.id, store });
    expect(replay).toMatchObject({ status: 'SUCCESS', count: 1, addedCount: 0, company: 'Example' });
    expect(readFileSync(outputPath)).toEqual(content);
    expect(await store.getJobExport(outputPath)).toMatchObject({ status: 'COMMITTED',
      digest: journal!.digest, identities: journal!.identities,
      previousDigest: journal!.digest, previousIdentities: journal!.identities });
  });

  it('leaves incompatible legacy rows untouched and rejects reading them', async () => {
    const id = randomUUID();
    sql.prepare('INSERT INTO runtime_records(kind,id,version,payload) VALUES(?,?,?,?)')
      .run('task', id, 1, JSON.stringify({ id, legacy: true }));
    const before = rows();
    store.close();
    store = new SqliteRuntimeStore(path);
    await expect(store.getTask(id)).rejects.toThrow();
    await expect(store.seedTask(taskFixture({ id }))).rejects.toThrow();
    expect(rows()).toEqual(before);
  });

  it('replays persisted tool receipts through the real runtime without executing the tool again', async () => {
    const task = taskFixture();
    await store.seedTask(task);
    const { run } = await store.claimTask(task.id, 30_000);
    const input = { query: 'jobs' };
    const checkpoint = checkpointFixture(task.id, run.id, { phase: 'TOOLS', modelCalls: 0, toolCalls: 1,
      pendingCalls: [{ id: 'replay', name: 'search', input }], messages: [
        { role: 'assistant', content: null, tool_calls: [{ id: 'replay', type: 'function',
          function: { name: 'search', arguments: JSON.stringify(input) } }] },
      ] });
    await store.saveCheckpoint(checkpoint);
    await store.saveToolExecution(toolExecutionSchema.parse({ ...meta(), taskId: task.id,
      callId: 'replay', name: 'search', inputHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      result: { found: 1 } }));
    store.close();
    store = new SqliteRuntimeStore(path);
    const runtime = new AgentRuntime({ store, runtimePolicy: { maxModelCalls: 1 },
      model: { callModel: async () => ({ text: 'done' }) },
      tools: { getDefinitions: () => [], registryTool: () => {},
        execute: async () => { throw new Error('tool must not execute twice'); } } });
    expect((await runtime.resume(task.id)).task).toMatchObject({ status: 'QUEUED', error: 'MODEL_BUDGET' });
    expect(await store.getRun(run.id)).toMatchObject({ modelCalls: 1, toolCalls: 1 });
    expect((await store.getLatestCheckpoint(task.id))?.messages).toContainEqual({
      role: 'tool', tool_call_id: 'replay', content: '{"found":1}',
    });
  });

  it('按用户取最新 200 条正序消息，按会话和同步游标读取未同步记录', async () => {
    const session = randomUUID();
    const thread = randomUUID();
    for (let i = 1; i <= 202; i++) {
      await store.appendMessage({ ...meta(), sessionId: session, role: 'user', text: String(i) }, 'alice');
    }
    await store.appendMessage({ ...meta(), sessionId: randomUUID(), role: 'user', text: 'other' }, 'bob');
    const list = await store.listAllMessages(200, 'alice');
    expect(list.map(m => m.text)).toEqual(Array.from({ length: 200 }, (_, i) => String(i + 3)));
    store.saveCodexThread('alice', session, thread, 'cwd', 'first', 'medium');
    store.markCodexSynced('alice', session, thread, 200);
    store.markCodexSynced('alice', session, thread, 199);
    store.saveCodexThread('alice', session, thread, 'cwd', 'second', 'high');
    expect(store.getCodexThread('alice', session)?.lastSyncedSeq).toBe(200);
    expect(store.codexHistory('alice', session, 200).map(m => m.seq)).toEqual([201, 202]);
    expect(store.codexHistory('bob', session, 0)).toEqual([]);
    store.saveCodexThread('alice', session, randomUUID(), 'cwd', 'first', 'medium');
    expect(store.getCodexThread('alice', session)?.lastSyncedSeq).toBe(0);
  });

  const interviewFixture = (question: string, mastery: 'unprepared' | 'fuzzy' | 'mastered' = 'unprepared'): InterviewCampaign => ({
    company: '字节跳动', jobTitle: '后端开发', jobTags: ['backend'], primaryJobTag: 'backend', writtenTestSummary: '笔试', writtenTestPassHint: '先做基础题',
    roundHints: { written: '编程', round1: '基础', round2: '设计', hr: '沟通' },
    heatmap: [{ topic: '基础八股', counts: { written: 0, round1: 1, round2: 0, hr: 0 } }],
    questions: [{ id: createHash('sha1').update(question).digest('hex'), company: '字节跳动', jobTitle: '后端开发', round: 'round1', category: '基础八股', question, answerOutline: '说明原理和边界', frequency: 1, sources: ['https://example.test/post'], mastery, jobTags: ['backend'], relevanceStatus: 'accepted' }],
  });
  const interviewPost = (url = 'https://example.test/post') => ({ id: randomUUID(), source: 'manual', sourceUrl: url, title: '测试面经', content: '问题：请解释 JVM 垃圾回收器如何选择以及线上如何排查。', contentHash: createHash('sha256').update(url).digest('hex'), fetchedAt: new Date().toISOString() });

  it('面经帖子 source_url 与原子题 question_key 幂等去重', () => {
    const campaign = interviewFixture('请解释 JVM 垃圾回收器如何选择以及线上如何排查。');
    store.upsertInterviewCampaign('user-a', campaign, [interviewPost(), interviewPost()]);
    store.upsertInterviewCampaign('user-a', campaign, [interviewPost(), interviewPost()]);
    expect(store.listInterviewBank('user-a').questions).toHaveLength(1);
    expect(sql.prepare('SELECT COUNT(*) AS count FROM interview_posts WHERE user_id=?').get('user-a')).toMatchObject({ count: 1 });
  });

  it('重抓更新题目时保留用户已标记的 mastery', () => {
    const campaign = interviewFixture('Redis 集群如何处理跨城市复制？');
    const saved = store.upsertInterviewCampaign('user-a', campaign, [interviewPost('https://example.test/redis')]);
    store.updateInterviewQuestionMastery('user-a', saved.questions[0].id, 'mastered');
    store.upsertInterviewCampaign('user-a', { ...campaign, questions: [{ ...campaign.questions[0], answerOutline: '新版答案' }] }, [interviewPost('https://example.test/redis')]);
    expect(store.listInterviewBank('user-a').questions[0].mastery).toBe('mastered');
  });

  it('面试库严格按 user_id 隔离', () => {
    store.upsertInterviewCampaign('user-a', interviewFixture('A 用户的真实问题'), [interviewPost('https://example.test/a')]);
    store.upsertInterviewCampaign('user-b', { ...interviewFixture('B 用户的真实问题'), company: '腾讯' }, [interviewPost('https://example.test/b')]);
    expect(store.listInterviewBank('user-a').campaigns.map(item => item.company)).toEqual(['字节跳动']);
    expect(store.listInterviewBank('user-b').campaigns.map(item => item.company)).toEqual(['腾讯']);
  });

  it('upsertInterviewCampaign 自动写入 company_job_tags 并去重别名', () => {
    const campaign = interviewFixture('跨境财务如何处理汇率风险？');
    campaign.companyId = 'company-test';
    campaign.jobTags = ['cross_border_finance'];
    campaign.primaryJobTag = 'cross_border_finance';
    store.upsertInterviewCampaign('user-a', campaign, [interviewPost('https://example.test/cross-border')]);
    store.upsertInterviewCampaign('user-a', campaign, [interviewPost('https://example.test/cross-border')]);
    const row = sql.prepare('SELECT * FROM company_job_tags WHERE company_id=? AND job_tag=?').get('company-test', 'cross_border_finance') as any;
    expect(JSON.parse(row.aliases_json)).toEqual(['后端开发']);
    expect(row.evidence_count).toBe(2);
  });

  it('公司级 job_tag 追加别名和 keywords 且重复写入不重复', () => {
    const first = store.upsertCompanyJobTag('company-fast', { jobTag: 'agent', displayName: 'Agent开发', rawJobTitle: 'AI应用开发', keywords: ['Agent', '智能体'] });
    store.upsertCompanyJobTag('company-fast', { jobTag: 'agent', rawJobTitle: 'AI应用开发', keywords: ['智能体', 'MCP'], evidenceDelta: 0 });
    expect(first?.jobTag).toBe('agent');
    expect(store.listCompanyJobTags('company-fast')).toEqual([expect.objectContaining({
      jobTag: 'agent',
      aliases: ['AI应用开发'],
      keywords: ['Agent', '智能体', 'MCP'],
      evidenceCount: 1,
    })]);
  });
});
