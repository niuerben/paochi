import { createHash, randomUUID } from 'node:crypto';
import {
  claimInputSchema,
  claimOutputSchema,
  runInputSchema,
  runOutputSchema,
  resumeInputSchema,
  resumeOutputSchema,
  taskSchema,
  runSchema,
  checkpointSchema,
  toolExecutionSchema,
  runtimePolicy,
  type RuntimePolicy,
  type AgentRuntimeDependencies,
  type ClaimOutput,
  type RunOutput,
  type ResumeOutput,
  type Task,
  type Run,
  type Checkpoint,
} from '@paochi/contracts';

export class AgentRuntime {
  static readonly runtimePolicy = runtimePolicy;
  readonly runtimePolicy: RuntimePolicy;

  constructor(private readonly deps: AgentRuntimeDependencies) {
    this.runtimePolicy = {
      ...runtimePolicy,
      ...deps.runtimePolicy,
    };
  }

  async claim(taskId: string): Promise<ClaimOutput> {
    claimInputSchema.parse({ taskId });
    const claimed = claimOutputSchema.parse(
      await this.deps.store.claimTask(taskId, this.runtimePolicy.defaultLeaseMs),
    );
    if (
      claimed.task.id !== taskId || claimed.run.taskId !== taskId ||
      claimed.run.sessionId !== claimed.task.sessionId ||
      claimed.run.generation !== claimed.task.generation ||
      claimed.task.status !== 'RUNNING' || claimed.run.status !== 'RUNNING' ||
      !claimed.task.leaseUntil
    ) {
      throw new Error('INVALID_CLAIM');
    }
    return claimed;
  }

  async run(runId: string): Promise<RunOutput> {
    runInputSchema.parse({ runId });
    let run = runSchema.parse(await this.deps.store.getRun(runId));
    let task = taskSchema.parse(await this.deps.store.getTask(run.taskId));
    this.checkIdentity(task, run);
    const saved = await this.deps.store.getLatestCheckpoint(task.id);
    let checkpoint = saved ? checkpointSchema.parse(saved) : this.initialCheckpoint(task, run);
    if (checkpoint.taskId !== task.id) throw new Error('CHECKPOINT_CONFLICT');
    if (checkpoint.phase === 'DONE') {
      if (checkpoint.pendingCalls.length > 0) throw new Error('CHECKPOINT_CONFLICT');
      if (checkpoint.runId !== run.id) throw new Error('CHECKPOINT_CONFLICT');
      if (task.status === 'RUNNING' && run.status === 'RUNNING') {
        return this.commit(task, run, checkpoint, 'SUCCEEDED');
      }
      return runOutputSchema.parse({ status: run.status, run, checkpoint });
    }
    if (task.status !== 'RUNNING' || run.status !== 'RUNNING') {
      return runOutputSchema.parse({ status: run.status, run, checkpoint });
    }
    if (checkpoint.runId !== run.id) {
      checkpoint = { ...checkpoint, runId: run.id, modelCalls: run.modelCalls, toolCalls: run.toolCalls };
    } else {
      run.modelCalls = Math.max(run.modelCalls, checkpoint.modelCalls);
      run.toolCalls = Math.max(run.toolCalls, checkpoint.toolCalls);
    }
    const started = Date.now();
    await this.deps.store.renewLease(task.id, run.id, this.runtimePolicy.defaultLeaseMs);
    let renewed = Date.now();

    for (;;) {
      task = await this.guard(run);
      if (Date.now() - started >= this.runtimePolicy.maxRunDurationMs) {
        return this.commit(task, run, checkpoint, 'QUEUED', 'RUN_TIMEOUT');
      }
      if (Date.now() - renewed >= this.runtimePolicy.heartbeatIntervalMs) {
        await this.deps.store.renewLease(task.id, run.id, this.runtimePolicy.defaultLeaseMs);
        renewed = Date.now();
        task = await this.guard(run);
      }

      if (checkpoint.phase === 'TOOLS') {
        while (checkpoint.pendingCalls.length > 0) {
          task = await this.guard(run);
          if (Date.now() - started >= this.runtimePolicy.maxRunDurationMs) {
            return this.commit(task, run, checkpoint, 'QUEUED', 'RUN_TIMEOUT');
          }
          if (Date.now() - renewed >= this.runtimePolicy.heartbeatIntervalMs) {
            await this.deps.store.renewLease(task.id, run.id, this.runtimePolicy.defaultLeaseMs);
            renewed = Date.now();
            task = await this.guard(run);
          }
          const call = checkpoint.pendingCalls[0];
          const inputHash = createHash('sha256').update(JSON.stringify(call.input) ?? 'null').digest('hex');
          const existing = await this.deps.store.getToolExecution(task.id, call.id);
          let result: unknown;
          if (existing) {
            const receipt = toolExecutionSchema.parse(existing);
            // 契约未限定历史回执的哈希算法；可识别的 SHA-256 值才在此比较。
            if (receipt.taskId !== task.id || receipt.callId !== call.id ||
                receipt.name !== call.name ||
                (/^[a-f\d]{64}$/i.test(receipt.inputHash) && receipt.inputHash.toLowerCase() !== inputHash)) {
              throw new Error('TOOL_CONFLICT');
            }
            result = receipt.result;
          } else {
            if (run.toolCalls >= this.runtimePolicy.maxToolCalls) {
              return this.commit(task, run, checkpoint, 'QUEUED', 'TOOL_BUDGET');
            }
            if (!this.deps.tools) throw new Error('TOOL_PORT_REQUIRED');
            task = await this.guard(run);
            run.toolCalls++;
            checkpoint.toolCalls = run.toolCalls;
            await this.save(run, checkpoint);
            result = await this.deps.tools.execute(call, task);
            this.checkIdentity(taskSchema.parse(await this.deps.store.getTask(task.id)), run);
            const now = new Date().toISOString();
            await this.deps.store.saveToolExecution(toolExecutionSchema.parse({
              id: randomUUID(), version: 1, createdAt: now, updatedAt: now,
              taskId: task.id, callId: call.id, name: call.name, inputHash, result,
            }));
          }

          checkpoint.messages.push({
            role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) ?? 'null',
          });
          checkpoint.pendingCalls.shift();
          const latest = taskSchema.parse(await this.deps.store.getTask(task.id));
          this.checkIdentity(latest, run);
          if (latest.status === 'WAITING_INPUT' ||
              call.name === 'present_interaction') {
            checkpoint.phase = 'WAITING_INPUT';
            return this.commit(latest, run, checkpoint, 'WAITING_INPUT');
          }
          if (latest.status === 'SUCCEEDED' || latest.status === 'FAILED' || latest.status === 'CANCELLED') {
            checkpoint.phase = 'DONE';
            return this.commit(latest, run, checkpoint, latest.status);
          }
          await this.save(run, checkpoint);
        }
        checkpoint.phase = 'MODEL';
        await this.save(run, checkpoint);
      }

      task = await this.guard(run);
      if (checkpoint.phase === 'WAITING_INPUT') {
        // 业务层已解除等待并重新认领后，使用新任务目标继续模型协议。
        checkpoint.messages.push({ role: 'user', content: JSON.stringify(task.payload) });
        checkpoint.phase = 'MODEL';
        await this.save(run, checkpoint);
      }
      if (run.modelCalls >= this.runtimePolicy.maxModelCalls) {
        return this.commit(task, run, checkpoint, 'QUEUED', 'MODEL_BUDGET');
      }
      if (!this.deps.model) throw new Error('MODEL_PORT_REQUIRED');
      run.modelCalls++;
      checkpoint.modelCalls = run.modelCalls;
      await this.save(run, checkpoint);
      const response = await this.deps.model.callModel({
        messages: checkpoint.messages,
        tools: this.deps.tools?.getDefinitions(),
      });
      task = await this.guard(run);
      const calls = response.tool_calls ?? [];
      checkpoint.messages.push({
        role: 'assistant', content: response.text ?? null,
        ...(calls.length > 0 ? { tool_calls: calls.map((call) => ({
          id: call.id, type: 'function' as const,
          function: { name: call.name, arguments: call.arguments },
        })) } : {}),
      });
      checkpoint.pendingCalls = calls.map((call) => ({
        id: call.id, name: call.name, input: JSON.parse(call.arguments),
      }));
      checkpoint.phase = calls.length > 0 ? 'TOOLS' : 'MODEL';
      await this.save(run, checkpoint);
    }
  }

  async resume(taskId: string): Promise<ResumeOutput> {
    resumeInputSchema.parse({ taskId });
    let task = taskSchema.parse(await this.deps.store.getTask(taskId));
    const latestRun = await this.deps.store.getLatestRun(taskId);
    let run = latestRun ? runSchema.parse(latestRun) : undefined;
    const saved = await this.deps.store.getLatestCheckpoint(taskId);
    const checkpoint = saved ? checkpointSchema.parse(saved) : undefined;
    if (checkpoint && checkpoint.taskId !== taskId) throw new Error('CHECKPOINT_CONFLICT');
    if (checkpoint?.phase === 'DONE') {
      if (!run || checkpoint.pendingCalls.length > 0) throw new Error('CHECKPOINT_CONFLICT');
      this.checkIdentity(task, run);
      if (checkpoint.runId !== run.id) throw new Error('CHECKPOINT_CONFLICT');
      if (task.status === 'RUNNING' && run.status === 'RUNNING') {
        const completed = await this.run(run.id);
        run = completed.run;
        task = taskSchema.parse(await this.deps.store.getTask(taskId));
      }
      return resumeOutputSchema.parse({ task, run });
    }
    if (task.status === 'QUEUED') {
      ({ task, run } = await this.claim(taskId));
    }
    if (!run) throw new Error('RUN_NOT_FOUND');
    this.checkIdentity(task, run);
    if (task.status === 'RUNNING' && run.status === 'RUNNING') {
      const result = await this.run(run.id);
      run = result.run;
      task = taskSchema.parse(await this.deps.store.getTask(taskId));
    }
    return resumeOutputSchema.parse({ task, run });
  }

  private checkIdentity(task: Task, run: Run): void {
    if (task.id !== run.taskId || task.sessionId !== run.sessionId) throw new Error('RUN_CONFLICT');
    if (task.generation !== run.generation) throw new Error('CONCURRENT_GENERATION_CONFLICT');
  }

  private async guard(run: Run): Promise<Task> {
    const task = taskSchema.parse(await this.deps.store.getTask(run.taskId));
    this.checkIdentity(task, run);
    if (task.status === 'CANCELLED') throw new Error('RUN_CANCELLED');
    // 租约时间和持有权由 renewLease 的存储实现裁决，运行时复核代次及任务状态。
    if (task.status !== 'RUNNING') {
      throw new Error('LEASE_REVOKED');
    }
    return task;
  }

  private initialCheckpoint(task: Task, run: Run): Checkpoint {
    const now = new Date().toISOString();
    const context = JSON.stringify({ reason: task.reason, payload: task.payload });
    return checkpointSchema.parse({
      id: randomUUID(), version: 1, createdAt: now, updatedAt: now,
      taskId: task.id, runId: run.id,
      messages: [{ role: 'user', content: context }], context,
      profileVersion: task.subject.kind === 'profile' ? task.subject.version : 0,
      phase: 'MODEL', modelCalls: run.modelCalls, toolCalls: run.toolCalls, pendingCalls: [],
    });
  }

  private async save(run: Run, checkpoint: Checkpoint): Promise<void> {
    await this.guard(run);
    checkpoint.updatedAt = new Date().toISOString();
    await this.deps.store.saveCheckpoint(checkpointSchema.parse(checkpoint));
  }

  private async commit(
    task: Task, run: Run, checkpoint: Checkpoint, status: Task['status'], error?: string,
  ): Promise<RunOutput> {
    const latest = taskSchema.parse(await this.deps.store.getTask(task.id));
    this.checkIdentity(latest, run);
    const finishedAt = new Date().toISOString();
    checkpoint.updatedAt = finishedAt;
    await this.deps.store.commitTask(task.id, run.id, status, {
      checkpoint: checkpointSchema.parse(checkpoint), expectedGeneration: run.generation, error,
      runUpdates: { modelCalls: run.modelCalls, toolCalls: run.toolCalls, finishedAt, error },
    });
    // commitTask 已确认提交；返回本次提交快照，避免依赖端口的读后写可见性。
    const result = runSchema.parse({
      ...run, status: status === 'QUEUED' ? 'INTERRUPTED' : status, finishedAt, error,
    });
    return runOutputSchema.parse({ status: result.status, run: result, checkpoint });
  }
}
