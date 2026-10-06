import { EventEmitter } from 'node:events';
import type { ModelEvent } from '../../../application/src/ports/model.js';
export class AgentEvents {
  private bus = new EventEmitter();
  private snapshots = new Map<string, string>();
  emit(runId: string, sessionId: string, event: ModelEvent) {
    if (event.type === 'TEXT_MESSAGE_CONTENT' || event.type === 'TEXT_MESSAGE_CHUNK')
      this.snapshots.set(
        runId,
        ((this.snapshots.get(runId) ?? '') + String(event.delta ?? '')).slice(-20000),
      );
    this.bus.emit('event', { ...event, runId, threadId: sessionId, timestamp: Date.now() });
    if (['RUN_FINISHED', 'RUN_ERROR'].includes(event.type)) this.finish(runId);
  }
  subscribe(fn: (e: ModelEvent) => void) {
    this.bus.on('event', fn);
    return () => {
      this.bus.off('event', fn);
    };
  }
  snapshot(runId: string) {
    return this.snapshots.get(runId) ?? '';
  }
  finish(runId: string) {
    this.snapshots.delete(runId);
  }
}
