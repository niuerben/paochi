import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  checkpointSchema, jobBatchSchema, jobExportSchema, runSchema, taskSchema, toolExecutionSchema,
  type Checkpoint, type JobBatch, type JobBatchStorePort, type JobExport, type Run,
  type RuntimeStorePort, type RuntimeWriteOwner, type Task, type ToolExecution,
} from '@paochi/contracts';

export class SqliteRuntimeStore implements RuntimeStorePort, JobBatchStorePort {
  private readonly db: DatabaseSync;

  constructor(path = resolve('data/app.sqlite')) {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS entities (
          kind TEXT NOT NULL,
          id TEXT NOT NULL,
          version INTEGER NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (kind, id)
        );
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  async seedTask(task: Task): Promise<void> {
    const value = taskSchema.parse(task);
    this.db.prepare('INSERT INTO entities (kind, id, version, payload) VALUES (?, ?, ?, ?)')
      .run('task', value.id, value.version, JSON.stringify(value));
  }

  async claimTask(taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }> {
    return this.transaction(() => {
      const task = this.requireTask(taskId);
      const now = new Date().toISOString();
      if (task.leaseUntil && Date.parse(task.leaseUntil) > Date.now()) throw new Error('LEASE_CONFLICT');
      if (task.status === 'RUNNING') {
        if (!task.lastRunId || !task.leaseUntil) throw new Error('LEASE_REVOKED');
        const { run: previous } = this.owner(taskId, task.lastRunId);
        const checkpoint = task.checkpointId
          ? this.read('checkpoint', task.checkpointId, checkpointSchema) : undefined;
        const currentCheckpoint = checkpoint?.taskId === taskId && checkpoint.runId === previous.id
          ? checkpoint : undefined;
        this.write('run', runSchema.parse({ ...previous, status: 'INTERRUPTED',
          modelCalls: Math.max(previous.modelCalls, currentCheckpoint?.modelCalls ?? 0),
          toolCalls: Math.max(previous.toolCalls, currentCheckpoint?.toolCalls ?? 0),
          finishedAt: now, updatedAt: now, version: previous.version + 1 }));
      } else if (task.status !== 'QUEUED') throw new Error('TASK_NOT_CLAIMABLE');
      const run = runSchema.parse({
        id: randomUUID(), version: 1, createdAt: now, updatedAt: now,
        taskId, sessionId: task.sessionId, parentRunId: task.lastRunId,
        generation: task.generation + 1, status: 'RUNNING', modelCalls: 0, toolCalls: 0,
      });
      const updated = taskSchema.parse({ ...task,
        version: task.version + 1, updatedAt: now, status: 'RUNNING', error: undefined,
        generation: run.generation, attempts: task.attempts + 1,
        lastRunId: run.id, leaseUntil: this.leaseUntil(leaseDurationMs),
      });
      this.write('run', run);
      this.write('task', updated);
      return { task: updated, run };
    });
  }

  async renewLease(taskId: string, runId: string, leaseDurationMs: number): Promise<void> {
    this.transaction(() => {
      const { task } = this.owner(taskId, runId);
      // Expiry alone does not supersede the current owner (long tools may outlive a lease).
      this.write('task', taskSchema.parse({ ...task, version: task.version + 1,
        updatedAt: new Date().toISOString(), leaseUntil: this.leaseUntil(leaseDurationMs) }));
    });
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    return this.read('task', taskId, taskSchema);
  }

  async getRun(runId: string): Promise<Run | undefined> {
    return this.read('run', runId, runSchema);
  }

  async getLatestRun(taskId: string): Promise<Run | undefined> {
    const task = this.read('task', taskId, taskSchema);
    if (!task?.lastRunId) return undefined;
    const run = this.read('run', task.lastRunId, runSchema);
    if (!run || run.taskId !== taskId || run.sessionId !== task.sessionId
      || run.generation !== task.generation) throw new Error('RUN_CONFLICT');
    return run;
  }

  async saveCheckpoint(checkpoint: Checkpoint): Promise<void> {
    const value = checkpointSchema.parse(checkpoint);
    this.transaction(() => {
      const { task } = this.owner(value.taskId, value.runId);
      this.writeCheckpoint(value);
      this.write('task', taskSchema.parse({ ...task, checkpointId: value.id,
        version: task.version + 1, updatedAt: new Date().toISOString() }));
    });
  }

  async getLatestCheckpoint(taskId: string): Promise<Checkpoint | undefined> {
    const task = this.read('task', taskId, taskSchema);
    if (!task?.checkpointId) return undefined;
    const checkpoint = this.read('checkpoint', task.checkpointId, checkpointSchema);
    if (!checkpoint || checkpoint.taskId !== taskId) throw new Error('CHECKPOINT_CONFLICT');
    return checkpoint;
  }

  async getToolExecution(taskId: string, callId: string): Promise<ToolExecution | undefined> {
    return this.read('toolExecution', JSON.stringify([taskId, callId]), toolExecutionSchema);
  }

  async saveToolExecution(execution: ToolExecution, writer?: RuntimeWriteOwner): Promise<void> {
    // The receipt contract has no runId/generation, so it cannot fence a superseded caller.
    const value = toolExecutionSchema.parse(execution);
    this.transaction(() => {
      this.requireTask(value.taskId);
      this.checkWriter(value.taskId, writer);
      const key = JSON.stringify([value.taskId, value.callId]);
      const existing = this.read('toolExecution', key, toolExecutionSchema);
      if (existing) {
        if (existing.taskId !== value.taskId || existing.callId !== value.callId
          || existing.name !== value.name || existing.inputHash !== value.inputHash
          || !isDeepStrictEqual(existing.result, value.result)) throw new Error('TOOL_CONFLICT');
        return;
      }
      this.write('toolExecution', value, key);
    });
  }

  async commitTask(
    taskId: string,
    runId: string,
    status: Task['status'],
    options: Parameters<RuntimeStorePort['commitTask']>[3] = {},
  ): Promise<void> {
    this.transaction(() => {
      const { task, run } = this.owner(taskId, runId);
      if (options.expectedGeneration !== undefined && task.generation !== options.expectedGeneration) {
        throw new Error('CONCURRENT_GENERATION_CONFLICT');
      }
      const checkpoint = options.checkpoint ? checkpointSchema.parse(options.checkpoint) : undefined;
      if (checkpoint && (checkpoint.taskId !== taskId || checkpoint.runId !== runId)) {
        throw new Error('CHECKPOINT_CONFLICT');
      }
      const now = new Date().toISOString();
      const updatedRun = runSchema.parse({ ...run, ...options.runUpdates,
        modelCalls: options.runUpdates?.modelCalls ?? checkpoint?.modelCalls ?? run.modelCalls,
        toolCalls: options.runUpdates?.toolCalls ?? checkpoint?.toolCalls ?? run.toolCalls,
        status: status === 'QUEUED' ? 'INTERRUPTED' : status,
        finishedAt: options.runUpdates?.finishedAt ?? now,
        error: options.error ?? options.runUpdates?.error,
        version: run.version + 1, updatedAt: now,
      });
      const updatedTask = taskSchema.parse({ ...task, status, error: options.error,
        checkpointId: checkpoint?.id ?? task.checkpointId, leaseUntil: undefined,
        version: task.version + 1, updatedAt: now,
      });
      if (checkpoint) this.writeCheckpoint(checkpoint);
      this.write('run', updatedRun);
      this.write('task', updatedTask);
    });
  }

  async saveJobBatch(batch: JobBatch, writer?: RuntimeWriteOwner): Promise<void> {
    // This validates current task state; JobBatch carries no caller runId/generation.
    const value = jobBatchSchema.parse(batch);
    this.transaction(() => {
      const task = this.requireTask(value.taskId);
      this.checkWriter(value.taskId, writer);
      if (!task.lastRunId) throw new Error('LEASE_REVOKED');
      this.owner(task.id, task.lastRunId);
      if (Date.parse(task.leaseUntil!) <= Date.now()) throw new Error('LEASE_EXPIRED');
      const existing = this.read('jobBatch', value.id, jobBatchSchema);
      if (existing) {
        if (!isDeepStrictEqual(existing, value)) throw new Error('JOB_BATCH_CONFLICT');
        return;
      }
      this.write('jobBatch', value);
    });
  }

  async getJobBatch(taskId: string, batchRef: string): Promise<JobBatch | undefined> {
    const batch = this.read('jobBatch', batchRef, jobBatchSchema);
    return batch?.taskId === taskId ? batch : undefined;
  }

  async getJobBatches(taskId: string, company: string): Promise<JobBatch[]> {
    return this.db.prepare(`SELECT payload FROM entities WHERE kind = 'jobBatch'
      AND json_extract(payload, '$.taskId') = ? AND json_extract(payload, '$.company') = ?
      ORDER BY json_extract(payload, '$.createdAt'), id`).all(taskId, company)
      .map((row) => jobBatchSchema.parse(JSON.parse(String(row.payload))));
  }

  async getJobExport(filePath: string): Promise<JobExport | undefined> {
    return this.read('jobExport', this.exportKey(filePath), jobExportSchema);
  }

  async saveJobExport(record: JobExport, writer?: RuntimeWriteOwner): Promise<void> {
    const value = jobExportSchema.parse(record);
    this.transaction(() => {
      // Like JobBatch, JobExport identifies the task, not the caller's run/generation.
      const task = this.requireTask(value.taskId);
      this.checkWriter(value.taskId, writer);
      if (!task.lastRunId) throw new Error('LEASE_REVOKED');
      this.owner(task.id, task.lastRunId);
      if (Date.parse(task.leaseUntil!) <= Date.now()) throw new Error('LEASE_EXPIRED');
      const key = this.exportKey(value.filePath);
      const existing = this.read('jobExport', key, jobExportSchema);
      if (existing && (existing.taskId !== value.taskId || existing.company !== value.company)) {
        throw new Error('JOB_EXPORT_CONFLICT');
      }
      const row = this.db.prepare('SELECT version FROM entities WHERE kind = ? AND id = ?')
        .get('jobExport', key);
      // Journal metadata belongs to the row; the payload remains the exact JobExport contract.
      this.writePayload('jobExport', key, Number(row?.version ?? 0) + 1, value);
    });
  }

  private exportKey(filePath: string): string {
    const path = resolve(filePath);
    return process.platform === 'win32' ? path.toLowerCase() : path;
  }

  private checkWriter(taskId: string, writer?: RuntimeWriteOwner): void {
    if (!writer) return;
    const { task } = this.owner(taskId, writer.runId);
    if (task.generation !== writer.generation) throw new Error('CONCURRENT_GENERATION_CONFLICT');
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private read<T>(kind: string, id: string, schema: { parse(value: unknown): T }): T | undefined {
    const row = this.db.prepare('SELECT payload FROM entities WHERE kind = ? AND id = ?').get(kind, id);
    return row ? schema.parse(JSON.parse(String(row.payload))) : undefined;
  }

  private write(kind: string, value: { id: string; version: number }, id = value.id): void {
    this.writePayload(kind, id, value.version, value);
  }

  private writePayload(kind: string, id: string, version: number, value: unknown): void {
    this.db.prepare(`INSERT INTO entities (kind, id, version, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT(kind, id) DO UPDATE SET version = excluded.version, payload = excluded.payload`)
      .run(kind, id, version, JSON.stringify(value));
  }

  private requireTask(taskId: string): Task {
    const task = this.read('task', taskId, taskSchema);
    if (!task) throw new Error('TASK_NOT_FOUND');
    return task;
  }

  private owner(taskId: string, runId: string): { task: Task; run: Run } {
    const task = this.requireTask(taskId);
    const run = this.read('run', runId, runSchema);
    if (!run || run.taskId !== taskId || run.sessionId !== task.sessionId) throw new Error('RUN_CONFLICT');
    if (task.generation !== run.generation) throw new Error('CONCURRENT_GENERATION_CONFLICT');
    if (task.lastRunId !== runId || task.status !== 'RUNNING' || run.status !== 'RUNNING'
      || !task.leaseUntil) throw new Error('LEASE_REVOKED');
    return { task, run };
  }

  private writeCheckpoint(checkpoint: Checkpoint): void {
    const existing = this.read('checkpoint', checkpoint.id, checkpointSchema);
    if (existing && existing.taskId !== checkpoint.taskId) throw new Error('CHECKPOINT_CONFLICT');
    this.write('checkpoint', checkpoint);
  }

  private leaseUntil(duration: number): string {
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('INVALID_LEASE_DURATION');
    return new Date(Date.now() + duration).toISOString();
  }
}
