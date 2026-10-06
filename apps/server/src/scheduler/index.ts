import type { AgentRuntime } from '../../../../packages/agent/src/runtime/index.js';
import type { CareerService } from '../../../../packages/application/src/services/career.js';
import { meta, now } from '../../../../packages/application/src/services/career.js';
import type { SourcePort } from '../../../../packages/application/src/ports/source.js';
import { NotificationService } from '../../../../packages/application/src/services/notifications.js';
import { DomainError } from '../../../../packages/domain/src/common.js';
export class Scheduler {
  private timer?: ReturnType<typeof setInterval>;
  private active = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private ticking = false;
  private scanning = false;
  private sourceController?: AbortController;
  private scanPromise?: Promise<unknown>;
  private stopped = false;
  private lastMaintain = 0;
  constructor(
    private runtime: AgentRuntime,
    private service: CareerService,
    private source: SourcePort,
    private board: string,
    readonly notifications: NotificationService,
    private canRunModel = () => this.runtime.model.configured,
  ) {}
  start() {
    this.stopped = false;
    this.runtime.recover(true);
    this.timer = setInterval(() => void this.tick(), 1000);
    void this.tick();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.sourceController?.abort();
    for (const { controller } of this.active.values())
      controller.abort(new DomainError('SERVER_STOPPING', '服务正在关闭'));
    await Promise.all([...this.active.values()].map((x) => x.promise));
    await this.scanPromise;
  }
  async tick() {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      for (const [id, entry] of this.active) {
        const w = this.service.store.get('workItem', id);
        if (!w || w.status === 'CANCELLED') entry.controller.abort();
        else if (w.status === 'RUNNING' && Date.parse(w.leaseUntil ?? '') - Date.now() < 21000)
          this.runtime.renew(w);
      }
      this.runtime.recover();
      for (const rule of this.service.store
        .list('triggerRule')
        .filter((r) => r.enabled && Date.parse(r.nextAt) <= Date.now())) {
        this.service.store.put(
          'triggerRule',
          { ...rule, nextAt: new Date(Date.now() + rule.intervalMs).toISOString() },
          '',
        );
        if (rule.kind === 'SOURCE' && !this.scanning) void this.scan();
        if (rule.kind === 'DEADLINE') this.notifications.deadlines();
      }
      if (this.canRunModel()) {
        while (this.active.size < 2) {
          if (!this.canRunModel()) break;
          const claimed = this.runtime.claim();
          if (!claimed) break;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(new Error('执行超过 90 秒')), 90000);
          const promise = this.runtime
            .execute(claimed.work, claimed.run, controller.signal)
            .finally(() => {
              clearTimeout(timeout);
              this.active.delete(claimed.work.id);
            });
          this.active.set(claimed.work.id, { controller, promise });
        }
      }
      if (Date.now() - this.lastMaintain > 300000) {
        this.service.store.maintain();
        this.lastMaintain = Date.now();
      }
    } finally {
      this.ticking = false;
    }
  }
  scan(): Promise<unknown> {
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = this.scanOnce().finally(() => {
      this.scanPromise = undefined;
    });
    return this.scanPromise;
  }
  private async scanOnce() {
    this.scanning = true;
    this.sourceController = new AbortController();
    const store = this.service.store;
    let src =
      store.list('source').find((s) => s.board === this.board) ??
      store.put('source', { ...meta(), board: this.board, jobCount: 0 });
    try {
      const jobs = await this.source.scan(
        this.board,
        AbortSignal.any([this.sourceController.signal, AbortSignal.timeout(20000)]),
      );
      store.transaction(() => {
        for (const j of jobs) this.service.upsertJob({ ...j, sourceId: src.id });
        src = store.put('source', {
          ...src,
          lastCheckedAt: now(),
          lastSuccessAt: now(),
          jobCount: jobs.length,
          error: undefined,
        });
      });
      return src;
    } catch (e) {
      src = store.put('source', {
        ...src,
        lastCheckedAt: now(),
        error: e instanceof Error ? e.message : '来源失败',
      });
      return src;
    } finally {
      this.scanning = false;
    }
  }
}
