import type { CareerService } from '../../../application/src/services/career.js';
import { meta, now } from '../../../application/src/services/career.js';
import type { ModelPort, ModelEvent, ModelResult } from '../../../application/src/ports/model.js';
import { applicationV2ToolSpecs } from '../../../application/src/services/application-v2.js';
import { toolSpecs } from '../../../contracts/src/tools/index.js';
import type {
  WorkItem,
  Run,
  Checkpoint,
  ModelMessage,
} from '../../../contracts/src/domain/runtime.js';
import type { ToolRegistry } from '../tools/index.js';
import { buildContext } from '../context/index.js';
import { summarizeSession } from '../memory/index.js';
import { DomainError } from '../../../domain/src/common.js';
export class AgentRuntime {
  constructor(
    readonly service: CareerService,
    readonly model: ModelPort,
    private tools: ToolRegistry,
    private emit: (runId: string, sessionId: string, event: ModelEvent) => void,
  ) {}
  claim(): { work: WorkItem; run: Run } | undefined {
    const store = this.service.store;
    return store.transaction(() => {
      const running = store.list('workItem').filter((w) => w.status === 'RUNNING');
      if (running.length >= 2) return;
      const profile = this.service.profile();
      const w = store
        .list('workItem')
        .filter((w) => w.status === 'QUEUED')
        .sort(
          (a, b) =>
            Number(a.reason === 'job-changed' && a.payload.manual !== true) -
            Number(b.reason === 'job-changed' && b.payload.manual !== true),
        )
        .find(
          (w) =>
            !running.some((r) => r.sessionId === w.sessionId) &&
            (w.subject.kind !== 'job' || !!profile.text || profile.entries.length > 0),
        );
      if (!w) return;
      const r: Run = {
        ...meta(),
        workItemId: w.id,
        sessionId: w.sessionId,
        parentRunId: w.lastRunId,
        generation: w.generation + 1,
        status: 'RUNNING',
        modelCalls: 0,
        toolCalls: 0,
      };
      const run = store.put('run', r);
      const work = store.put('workItem', {
        ...w,
        status: 'RUNNING',
        generation: run.generation,
        attempts: w.attempts + 1,
        leaseUntil: new Date(Date.now() + 30000).toISOString(),
        lastRunId: run.id,
        error: undefined,
      });
      return { work, run };
    });
  }
  owns(w: WorkItem) {
    const current = this.service.store.get('workItem', w.id);
    return current?.status === 'RUNNING' && current.generation === w.generation;
  }
  renew(w: WorkItem) {
    if (this.owns(w)) {
      const current = this.service.require('workItem', w.id);
      this.service.store.put(
        'workItem',
        { ...current, leaseUntil: new Date(Date.now() + 30000).toISOString() },
        '',
      );
    }
  }
  recover(force = false) {
    const store = this.service.store;
    store.transaction(() => {
      for (const w of store
        .list('workItem')
        .filter(
          (w) => w.status === 'RUNNING' && (force || Date.parse(w.leaseUntil ?? '') < Date.now()),
        )) {
        if (w.lastRunId) {
          const r = store.get('run', w.lastRunId);
          if (r) store.put('run', { ...r, status: 'INTERRUPTED', finishedAt: now() });
        }
        store.put('workItem', {
          ...w,
          status: w.attempts < 3 ? 'QUEUED' : 'FAILED',
          generation: w.generation + 1,
          leaseUntil: undefined,
          error: '上次执行中断，已从检查点恢复',
        });
      }
    });
  }
  async execute(w: WorkItem, r: Run, signal: AbortSignal) {
    const store = this.service.store;
    const fire = (event: ModelEvent) => this.emit(r.id, r.sessionId, event);
    let messages: ModelMessage[] = [];
    let context = '';
    let cp: Checkpoint | undefined;
    let modelCalls = 0;
    let toolCalls = 0;
    let text = '';
    const versionConflictRecoveryMessage = 'VERSION_CONFLICT_RECOVERY_USED: 本次版本冲突恢复已使用。先调用 get_form_field_batch，使用当前引用获取批次后重新生成操作，不得替换旧调用的版本号直接重放写入。';
    const v2 = w.subject.kind === 'task' && this.service.applicationV2?.isV2(w.subject.id);
    const assert = () => {
      signal.throwIfAborted();
      if (!this.owns(w)) throw new DomainError('LEASE_REVOKED', '执行已停止', 409);
    };
    const checkpoint = (
      phase: Checkpoint['phase'],
      pendingCalls: Checkpoint['pendingCalls'] = [],
    ) => {
      assert();
      cp = store.put('checkpoint', {
        ...(cp ?? meta()),
        workItemId: w.id,
        runId: r.id,
        messages,
        context,
        profileVersion: this.service.profile().version,
        phase,
        modelCalls,
        toolCalls,
        pendingCalls,
      });
      const current = this.service.require('workItem', w.id);
      store.put('workItem', { ...current, checkpointId: cp.id }, '');
    };
    const yieldRun = () => {
      store.transaction(() => {
        store.put('run', { ...this.service.require('run', r.id), status: 'SUCCEEDED', modelCalls, toolCalls, finishedAt: now() });
        const current = this.service.require('workItem', w.id);
        store.put('workItem', { ...current, status: 'QUEUED', attempts: Math.max(0, current.attempts - 1), leaseUntil: undefined });
      });
      fire({ type: 'RUN_FINISHED', result: { status: 'QUEUED' } });
    };
    try {
      assert();
      fire({ type: 'RUN_STARTED' });
      cp = w.checkpointId ? store.get('checkpoint', w.checkpointId) : undefined;
      if (cp) {
        messages = cp.messages;
        text = messages.filter((m) => m.role === 'assistant').at(-1)?.content ?? '';
        context = cp.context;
        // Budgets and counts belong to this Run; completed checkpoint effects remain reusable.
        modelCalls = 0;
        toolCalls = 0;
        if (cp.phase === 'WAITING_INPUT') {
          context = buildContext(this.service, w).system;
          const data = v2 ? this.service.applicationV2!.contextData(w.subject.id) : undefined;
          messages = [
            ...messages,
            { role: 'user', content: JSON.stringify(v2 ? { input: w.payload.response ?? w.payload,
              currentReferences: { taskId: w.subject.id, taskVersion: this.service.require('task', w.subject.id).version,
                ...(data?.material ? { artifactId: data.material.id, artifactVersion: data.material.version } : {}),
                ...(data?.observation ? { formSnapshotId: data.observation.id } : {}) } } : w.payload.response ?? w.payload) },
          ];
          modelCalls = 0;
          toolCalls = 0;
          checkpoint('MODEL');
        }
      } else {
        if (w.subject.kind === 'task') {
          this.service.startPreparation(w.subject.id);
        }
        context = buildContext(this.service, w).system;
        const subject = w.subject.kind === 'task'
          ? { ...w.subject, version: this.service.require('task', w.subject.id).version } : w.subject;
        messages = [
          {
            role: 'user',
            content: JSON.stringify({ reason: w.reason, payload: w.payload, subject }),
          },
        ];
        checkpoint('MODEL');
      }
      while (cp?.phase !== 'DONE') {
        assert();
        if (v2 && cp?.phase !== 'TOOLS' && this.service.applicationV2!.hasBlockingCard(w)) {
          checkpoint('WAITING_INPUT'); this.finish(w, r, 'WAITING_INPUT', modelCalls, toolCalls);
          fire({ type: 'RUN_FINISHED', result: { status: 'WAITING_INPUT' } }); return;
        }
        if (cp?.phase === 'TOOLS' && cp.pendingCalls.length) {
          const singlePendingCall = cp.pendingCalls.length === 1;
          for (const call of cp.pendingCalls) {
            assert();
            if (toolCalls >= 8) {
              if (v2) { yieldRun(); return; }
              throw new DomainError('TOOL_BUDGET', '已达到本次工具调用上限');
            }
            const step = store.put('step', {
              ...meta(),
              runId: r.id,
              kind: 'TOOL_CALL',
              name: call.name,
              status: 'STARTED',
              input: call.input,
            });
            let result: unknown;
            try {
              result = await this.tools.execute(w, call.id, call.name, call.input, signal);
            } catch (e) {
              if (e instanceof DomainError && e.code === 'LEASE_REVOKED') throw e;
              result = {
                ok: false,
                error: {
                  code: e instanceof DomainError ? e.code : 'TOOL_FAILED',
                  message: e instanceof Error ? e.message : '工具失败',
                  ...(e instanceof DomainError && e.currentVersion !== undefined ? { currentVersion: e.currentVersion } : {}),
                },
              };
            }
            assert();
            toolCalls++;
            messages = [
              ...messages,
              { role: 'tool', content: JSON.stringify(result), tool_call_id: call.id },
            ];
            const batchFailure = v2 && ['get_form_field_batch', 'define_form_fields_batch', 'get_form_field_choices', 'save_form_answers_batch'].includes(call.name) &&
              result && typeof result === 'object' && 'ok' in result && result.ok === false
              ? (result as unknown as { error: { code: string; message: string } }).error : undefined;
            const recoverVersionConflict = batchFailure?.code === 'VERSION_CONFLICT' && singlePendingCall &&
              !messages.some(m => m.role === 'user' && m.content === versionConflictRecoveryMessage);
            store.transaction(() => {
              const failed =
                !!result && typeof result === 'object' && 'ok' in result && result.ok === false;
              store.put('step', {
                ...step,
                status: failed ? 'FAILED' : 'COMPLETED',
                output: result,
              });
              const remaining = cp!.pendingCalls.filter((c) => c.id !== call.id);
              if (recoverVersionConflict) {
                context = buildContext(this.service, this.service.require('workItem', w.id)).system;
                messages = [...messages, { role: 'user', content: versionConflictRecoveryMessage }];
              }
              checkpoint(remaining.length ? 'TOOLS' : 'MODEL', remaining);
            });
            fire({
              type: 'TOOL_CALL_RESULT',
              toolCallId: call.id,
              messageId: step.id,
              content: JSON.stringify(result),
            });
            if (recoverVersionConflict) break;
            if (['get_form_field_batch', 'define_form_fields_batch', 'get_form_field_choices', 'save_form_answers_batch'].includes(call.name) &&
              result && typeof result === 'object' && 'ok' in result && result.ok === false) {
              const failure = (result as unknown as { error: { code: string; message: string } }).error;
              checkpoint('MODEL');
              throw new DomainError(failure.code, failure.message);
            }
          }
          const waiting = store
            .list('card')
            .some((c) => c.workItemId === w.id && c.status === 'OPEN');
          if (waiting || (v2 && this.service.applicationV2!.blocking(w))) {
            checkpoint('WAITING_INPUT');
            this.finish(w, r, 'WAITING_INPUT', modelCalls, toolCalls);
            fire({ type: 'RUN_FINISHED', result: { status: 'WAITING_INPUT' } });
            return;
          }
        }
        assert();
        if (v2) {
          await this.service.applicationV2!.prepareFiles(w, signal, assert);
          context = buildContext(this.service, this.service.require('workItem', w.id)).system;
        }
        if (modelCalls >= 5) {
          if (v2) { yieldRun(); return; }
          throw new DomainError('MODEL_BUDGET', '已达到本次模型调用上限');
        }
        const step = store.put('step', {
          ...meta(),
          runId: r.id,
          kind: 'MODEL_CALL',
          name: 'model',
          status: 'STARTED',
          input: { messageCount: messages.length },
        });
        modelCalls++;
        const batch = v2 ? this.service.applicationV2!.contextData(w.subject.id).batch : undefined;
        const result = await this.model.complete({
          messages: batch?.status === 'OPEN' ? messages.map((m, index) => m.role === 'tool' && index < messages.length - 1 &&
            !(index === messages.length - 2 && messages.at(-1)?.content === versionConflictRecoveryMessage)
            ? { ...m, content: JSON.stringify({ stored: true, toolCallId: m.tool_call_id, instruction: '使用当前批次上下文和回执版本' }) } : m) : messages,
          system: context,
          runId: r.id,
          sessionId: r.sessionId,
          signal,
          tools: this.tools.definitions(w),
          onEvent: fire,
          maxOutputTokens: batch?.status === 'OPEN' ? batch.maxOutputTokens : 8192,
        });
        assert();
        text = result.message.content ?? '';
        // Diagnostics must survive a later JSON/schema failure.
        store.transaction(() => {
          store.put('step', { ...step, status: 'COMPLETED', output: { ...result.message,
            finishReason: result.finishReason, streamCompleted: result.streamCompleted,
            batch: batch && { id: batch.id, cursor: batch.cursor, size: batch.activeIds.length, retries: batch.retries } } });
          store.put('usage', {
            ...meta(),
            runId: r.id,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            attempt: w.attempts,
            failed: false,
          });
        });
        let pending: Checkpoint['pendingCalls'];
        try { pending = this.parseModelResponse(w, result); }
        catch (error) {
          const failure = error instanceof DomainError ? error : new DomainError('MODEL_JSON_INVALID', String(error));
          store.put('step', { ...step, status: 'FAILED', output: { ...result.message, finishReason: result.finishReason,
            streamCompleted: result.streamCompleted, error: { code: failure.code, message: failure.message },
            batch: batch && { id: batch.id, cursor: batch.cursor, size: batch.activeIds.length, retries: batch.retries } } });
          const usage = store.list('usage').filter(u => u.runId === r.id).at(-1);
          if (usage) store.put('usage', { ...usage, failed: true });
          if (!this.recoverModelBatch(w, failure)) throw failure;
          messages = [...messages, { role: 'user', content: `${failure.code}: 当前批次未执行。读取 get_form_field_batch 获取当前批次后重新调用写入工具，勿只返回说明文字。` }];
          checkpoint('MODEL'); continue;
        }
        store.transaction(() => {
          messages = [...messages, result.message];
          checkpoint(pending.length ? 'TOOLS' : 'DONE', pending);
        });
        if (!result.message.tool_calls?.length) break;
      }
      assert();
      if (v2 && this.service.applicationV2!.blocking(w, true)) {
        if (text) store.put('message', { ...meta(), sessionId: r.sessionId, role: 'assistant', text, workItemId: w.id });
        checkpoint('WAITING_INPUT'); this.finish(w, r, 'WAITING_INPUT', modelCalls, toolCalls);
        fire({ type: 'RUN_FINISHED', result: { status: 'WAITING_INPUT' } }); return;
      }
      store.transaction(() => {
        if (text)
          store.put('message', {
            ...meta(),
            sessionId: r.sessionId,
            role: 'assistant',
            text,
            workItemId: w.id,
          });
        this.finish(w, r, 'SUCCEEDED', modelCalls, toolCalls);
        summarizeSession(store, r.sessionId);
      });
      fire({ type: 'RUN_FINISHED' });
    } catch (e) {
      const error = e instanceof DomainError && e.code.startsWith('MODEL_') ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : '执行失败';
      for (const step of store
        .list('step')
        .filter((s) => s.runId === r.id && s.status === 'STARTED'))
        store.put('step', { ...step, status: 'FAILED', output: { error } });
      const current = store.get('workItem', w.id);
      if (current && current.generation === w.generation) {
        const cancelled = current.status === 'CANCELLED';
        const interrupted =
          signal.aborted &&
          signal.reason instanceof DomainError &&
          signal.reason.code === 'SERVER_STOPPING';
        const retry = interrupted || (!cancelled && w.attempts < 3 && !(e instanceof DomainError));
        store.transaction(() => {
          store.put('run', {
            ...this.service.require('run', r.id),
            status: cancelled ? 'CANCELLED' : interrupted ? 'INTERRUPTED' : 'FAILED',
            modelCalls,
            toolCalls,
            finishedAt: now(),
            error,
          });
          store.put('workItem', {
            ...current,
            status: cancelled ? 'CANCELLED' : retry ? 'QUEUED' : 'FAILED',
            leaseUntil: undefined,
            error,
          });
        });
      } else
        store.put('run', {
          ...this.service.require('run', r.id),
          status: 'CANCELLED',
          finishedAt: now(),
          error,
        });
      fire({ type: 'RUN_ERROR', message: error });
    }
  }
  private parseModelResponse(w: WorkItem, result: ModelResult): Checkpoint['pendingCalls'] {
    if (result.finishReason === 'length') throw new DomainError('MODEL_OUTPUT_TRUNCATED', '模型输出达到额度，未执行工具');
    if (result.finishReason === 'content_filter') throw new DomainError('MODEL_CONTENT_FILTERED', '模型输出被上游过滤，未执行工具');
    if (result.streamCompleted === false) throw new DomainError('MODEL_STREAM_INCOMPLETE', '模型流未正常完成，未执行工具');
    const names = this.tools.definitions(w).map(t => t.name as string);
    const ids = new Set<string>();
    const pending = (result.message.tool_calls ?? []).map(c => {
      let input: unknown;
      try { input = JSON.parse(c.function.arguments); }
      catch (error) { throw new DomainError('MODEL_JSON_INVALID', `${c.function.name}: 参数长度 ${c.function.arguments.length}; ${error instanceof Error ? error.message : String(error)}`); }
      if (!names.includes(c.function.name) || ids.has(c.id)) throw new DomainError('TOOL_NOT_ALLOWED', '模型工具未获允许或调用 ID 重复');
      ids.add(c.id);
      const spec = c.function.name in applicationV2ToolSpecs ? applicationV2ToolSpecs[c.function.name as keyof typeof applicationV2ToolSpecs]
        : toolSpecs[c.function.name as keyof typeof toolSpecs];
      const parsed = spec.input.safeParse(input);
      if (!parsed.success) throw new DomainError('MODEL_TOOL_VALIDATION_FAILED', `${c.function.name}: ${parsed.error.message}`);
      return { id: c.id, name: c.function.name, input: parsed.data };
    });
    const b = w.subject.kind === 'task' ? this.service.applicationV2?.contextData(w.subject.id).batch : undefined;
    if (b?.status === 'OPEN' && !pending.length) throw new DomainError('MODEL_TOOL_REQUIRED', '当前批次尚未完成，模型未调用工具');
    return pending;
  }
  private recoverModelBatch(w: WorkItem, error: DomainError) {
    if (!['MODEL_OUTPUT_TRUNCATED', 'MODEL_JSON_INVALID', 'MODEL_TOOL_REQUIRED'].includes(error.code) || w.subject.kind !== 'task') return false;
    const app = this.service.applicationV2;
    const b = app?.contextData(w.subject.id).batch;
    if (!app || !b || b.status !== 'OPEN') return false;
    if (b.retries >= 2 || (error.code === 'MODEL_TOOL_REQUIRED' && b.retries > 0)) {
      b.status = 'FAILED'; app.repository.save('formBatch', b); return false;
    }
    if (error.code === 'MODEL_OUTPUT_TRUNCATED' || (error.code === 'MODEL_JSON_INVALID' && b.retries > 0)) {
      const count = b.activeIds.length || b.size;
      b.size = Math.min(b.size, count);
      if (count > 1) b.size = Math.max(1, Math.floor(count / 2));
      else if (error.code === 'MODEL_OUTPUT_TRUNCATED' && b.maxOutputTokens === 8192) b.maxOutputTokens = 16384;
      else if (error.code === 'MODEL_OUTPUT_TRUNCATED') { b.status = 'FAILED'; app.repository.save('formBatch', b); return false; }
      b.activeIds = [];
    }
    b.retries++; app.repository.save('formBatch', b); return true;
  }
  private finish(
    w: WorkItem,
    r: Run,
    status: 'SUCCEEDED' | 'WAITING_INPUT',
    modelCalls: number,
    toolCalls: number,
  ) {
    const store = this.service.store;
    const current = this.service.require('workItem', w.id);
    store.put('run', {
      ...this.service.require('run', r.id),
      status,
      modelCalls,
      toolCalls,
      finishedAt: now(),
    });
    store.put('workItem', { ...current, status, leaseUntil: undefined });
  }
}
