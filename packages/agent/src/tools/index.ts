import { createHash } from 'node:crypto';
import { z } from 'zod';
import { toolSpecs, toolPolicies, type ToolName } from '../../../contracts/src/tools/index.js';
import type { WorkItem } from '../../../contracts/src/domain/runtime.js';
import type { CareerService } from '../../../application/src/services/career.js';
import { meta } from '../../../application/src/services/career.js';
import { AgentToolService } from '../../../application/src/services/agent-tools.js';
import type { SourcePort } from '../../../application/src/ports/source.js';
import { DomainError } from '../../../domain/src/common.js';
export class ToolRegistry {
  constructor(
    private service: CareerService,
    private source: SourcePort,
  ) {}
  definitions(w: WorkItem) {
    const names = (Object.keys(toolSpecs) as ToolName[]).filter((n) =>
      toolPolicies[n].workflows.includes(w.workflow),
    );
    return names.map((name) => ({
      name,
      description: toolSpecs[name].description,
      parameters: z.toJSONSchema(toolSpecs[name].input, { io: 'input' }) as Record<string, unknown>,
    }));
  }
  async execute(w: WorkItem, callId: string, name: string, raw: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.definitions(w).some((t) => t.name === name))
      throw new DomainError('TOOL_NOT_ALLOWED', '当前工作未提供这项工具');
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
      const result = spec.output.parse(new AgentToolService(this.service).execute(w, key, input));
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
