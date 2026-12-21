import type { syncEventOutput } from '@paochi/contracts';
import type { z } from 'zod';
import type { PaochiClient } from './client.js';

export type SyncEvent = z.infer<typeof syncEventOutput>;

export interface SyncSubscriberOptions {
  cursor?: number;
  intervalMs?: number;
  maxBackoffMs?: number;
  onEvents: (events: SyncEvent[]) => void;
  onError?: (error: unknown) => void;
}

export class SyncSubscriber {
  private readonly client: PaochiClient;
  private readonly baseIntervalMs: number;
  private readonly maxBackoffMs: number;
  private readonly onEvents: (events: SyncEvent[]) => void;
  private readonly onError?: (error: unknown) => void;
  private cursor: number;
  private backoffMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;

  constructor(client: PaochiClient, options: SyncSubscriberOptions) {
    this.client = client;
    this.cursor = options.cursor ?? 0;
    this.baseIntervalMs = options.intervalMs ?? 1500;
    this.maxBackoffMs = options.maxBackoffMs ?? 15000;
    this.backoffMs = this.baseIntervalMs;
    this.onEvents = options.onEvents;
    this.onError = options.onError;
  }

  getCursor(): number {
    return this.cursor;
  }

  async pollOnce(): Promise<SyncEvent[]> {
    const wasRunning = !this.stopped;
    const events = await this.client.listSyncEvents(this.cursor);
    if (wasRunning && this.stopped) return [];
    if (events.length > 0) {
      const latestCursor = events[events.length - 1]?.cursor ?? this.cursor;
      if (latestCursor > this.cursor) {
        this.cursor = latestCursor;
      }
      this.onEvents(events);
    }
    this.backoffMs = this.baseIntervalMs;
    return events;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      try {
        await this.pollOnce();
      } catch (err) {
        this.onError?.(err);
        this.backoffMs = Math.min(this.maxBackoffMs, this.backoffMs * 2);
      }
      if (!this.stopped) {
        this.timer = setTimeout(tick, this.backoffMs);
      }
    };
    this.timer = setTimeout(tick, 0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
