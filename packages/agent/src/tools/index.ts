import { createHash } from 'node:crypto';
import { z } from 'zod';
import { toolSpecs, toolPolicies, type ToolName } from '../../../contracts/src/tools/index.js';
import type { WorkItem } from '../../../contracts/src/domain/runtime.js';
import type { CareerService } from '../../../application/src/services/career.js';
import { meta } from '../../../application/src/services/career.js';
import { AgentToolService } from '../../../application/src/services/agent-tools.js';
import type { SourcePort } from '../../../application/src/ports/source.js';
import { DomainError } from '../../../domain/src/common.js';
import { applicationV2ToolSpecs, type ApplicationV2ToolName } from '../../../application/src/services/application-v2.js';
import { materialToolSpecs } from '../../../contracts/src/tools/materials.js';
export class ToolRegistry {
  constructor(
    private service: CareerService,
    private source: SourcePort,
  ) {}
  definitions(w: WorkItem) {
    const names = (Object.keys(toolSpecs) as ToolName[]).filter((n) =>
      toolPolicies[n].workflows.includes(w.workflow),
    );
    const v2 = w.subject.kind === 'task' && w.workflow === 'prepare-and-apply' && this.service.applicationV2?.isV2(w.subject.id);
    const definitions = names.filter(n => !v2 || !['get_application_context', 'save_draft'].includes(n)).map((name) => ({
      name,
      description: toolSpecs[name].description,
      parameters: z.toJSONSchema(toolSpecs[name].input, { io: 'input' }) as Record<string, unknown>,
    }));
    if (v2) for (const [name, spec] of Object.entries(applicationV2ToolSpecs)) definitions.push({ name: name as ToolName, description: spec.description, parameters: z.toJSONSchema(spec.input, { io: 'input' }) as Record<string, unknown> });
    const batch = v2 ? this.service.applicationV2!.contextData(w.subject.id).batch : undefined;
    if (batch?.status === 'OPEN') return definitions.filter(t => [
      'get_form_field_batch', 'get_form_field_choices',
      batch.phase === 'DEFINE' ? 'define_form_fields_batch' : 'save_form_answers_batch',
      ...(batch.phase === 'ANSWERS' ? ['present_interaction', 'get_profile', 'list_evidence'] : []),
    ].includes(t.name));
    return definitions;
  }
  async execute(w: WorkItem, callId: string, name: string, raw: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.definitions(w).some((t) => t.name === name))
      throw new DomainError('TOOL_NOT_ALLOWED', '当前工作未提供这项工具');
    if (name in applicationV2ToolSpecs) {
      const spec = applicationV2ToolSpecs[name as ApplicationV2ToolName];
      const input = spec.input.parse(raw);
      const hash = createHash('sha256').update(JSON.stringify({ name, input })).digest('hex');
      const previous = this.service.store.list('toolExecution').find(t => t.workItemId === w.id && t.callId === callId);
      if (previous) { if (previous.inputHash !== hash) throw new DomainError('TOOL_CONFLICT', '工具调用内容已变化', 409); return previous.result; }
      this.assertOwns(w);
      const operationSignal = AbortSignal.any([signal, AbortSignal.timeout(name in materialToolSpecs ? 5000 : 60000)]);
      const result = await this.service.applicationV2!.execute(w, name as ApplicationV2ToolName, input, operationSignal, () => this.assertOwns(w));
      operationSignal.throwIfAborted(); this.assertOwns(w);
      return this.commit(w, callId, name, hash, spec.output.parse(result));
    }
    const key = name as ToolName;
    const spec = toolSpecs[key];
    signal = AbortSignal.any([signal, AbortSignal.timeout(toolPolicies[key].timeoutMs)]);
    this.assertOwns(w);
    const input = spec.input.parse(raw);
    const hash = createHash('sha256').update(JSON.stringify({ name, input })).digest('hex');
    const store = this.service.store;
    const previous = store
      .list('toolExecution')
      .find((t) => t.workItemId === w.id && t.callId === callId);
    if (previous) {
      if (previous.inputHash !== hash)
        throw new DomainError('TOOL_CONFLICT', '工具调用内容已变化', 409);
      return previous.result;
    }
    if (key === 'read_public_source') {
      const v = toolSpecs.read_public_source.input.parse(input);
      const src = this.service.require('source', v.sourceId);
      const result = await this.source.read(src.board, v.resourceId, signal);
      signal.throwIfAborted();
      this.assertOwns(w);
      return this.commit(w, callId, name, hash, spec.output.parse(result));
    }
    return store.transaction(() => {
      this.assertOwns(w);
      const v2 = w.subject.kind === 'task' && this.service.applicationV2?.isV2(w.subject.id);
      const rawResult = v2 && key === 'present_interaction' ? this.service.applicationV2!.presentClarification(w, input)
        : v2 && key === 'get_profile' ? { profile: this.service.profile(), evidence: this.service.applicationV2!.evidenceForTask(w.subject.id) }
        : v2 && key === 'list_evidence' ? this.service.applicationV2!.evidenceForTask(w.subject.id).slice(-toolSpecs.list_evidence.input.parse(input).limit)
        : new AgentToolService(this.service).execute(w, key, input);
      if (v2 && (key === 'get_profile' || key === 'list_evidence')) {
        const subjectId = 'subjectId' in input ? input.subjectId : undefined;
        if (subjectId && subjectId !== w.subject.id) throw new DomainError('SUBJECT_MISMATCH', '仅允许读取当前任务依据');
      }
      const result = spec.output.parse(rawResult);
      return this.commit(w, callId, name, hash, result);
    });
  }
  private assertOwns(w: WorkItem) {
    const current = this.service.require('workItem', w.id);
    if (current.status !== 'RUNNING' || current.generation !== w.generation)
      throw new DomainError('LEASE_REVOKED', '执行已停止', 409);
  }
  private commit(w: WorkItem, callId: string, name: string, inputHash: string, result: unknown) {
    this.service.store.put('toolExecution', {
      ...meta(),
      workItemId: w.id,
      callId,
      name,
      inputHash,
      result,
    });
    return result;
  }
}
