import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { fixture, opportunity } from '../fixtures/helpers.js';
import { meta } from '../../packages/application/src/services/career.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
const stores: Array<{ close(): void }> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T11:59:00Z'));
});
afterEach(() => {
  stores.splice(0).forEach((s) => s.close());
  vi.useRealTimers();
});
it('quiet hours, viewing suppression, claim dedup and sent quota survive in storage', () => {
  const f = fixture();
  stores.push(f.store);
  const policy = f.store.list('policy')[0]!;
  f.store.put('policy', { ...policy, timezone: 'UTC', opportunityLimit: 1 });
  const o = opportunity(f);
  f.service.makeOpportunityCard(o);
  const d = f.store.put('device', {
    ...meta(),
    name: 'desktop',
    kind: 'WINDOWS',
    tokenHash: 'fixture',
    revoked: false,
    lastSeenAt: new Date().toISOString(),
  });
  const ns = new NotificationService(f.service);
  expect(ns.claim(d.id, new Date('2026-10-06T23:00:00Z'))).toHaveLength(0);
  const first = ns.claim(d.id, new Date('2026-10-06T12:00:00Z'));
  expect(first).toHaveLength(1);
  expect(ns.claim(d.id, new Date('2026-10-06T12:00:01Z'))).toHaveLength(0);
  ns.acknowledge(first[0]!.delivery.id, d.id, true);
  const another = f.store.put('opportunity', { ...o, ...meta(), handling: 'NEW' });
  f.service.makeOpportunityCard(another);
  expect(ns.claim(d.id, new Date('2026-10-06T12:01:00Z'))).toHaveLength(0);
});
it('handled subjects stop pending notification delivery', () => {
  const f = fixture();
  stores.push(f.store);
  const o = opportunity(f);
  f.service.makeOpportunityCard(o);
  f.service.closeCards('opportunity', o.id);
  expect(f.store.list('notification')[0]?.handledAt).toBeDefined();
});
