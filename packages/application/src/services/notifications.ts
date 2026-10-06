import type { CareerService } from './career.js';
import { meta, now } from './career.js';
import { isQuiet, localClock } from '../../../domain/src/notification/index.js';
export class NotificationService {
  constructor(private service: CareerService) {}
  claim(deviceId: string, at = new Date()) {
    const s = this.service,
      store = s.store;
    return store.transaction(() => {
      const device = s.require('device', deviceId);
      if (device.revoked || device.kind !== 'WINDOWS') return [];
      const policy = store.list('policy')[0]!;
      const clock = localClock(at, policy.timezone);
      if (policy.paused || isQuiet(clock.hour, policy.quietStart, policy.quietEnd)) return [];
      const output = [];
      for (const n of store
        .list('notification')
        .filter(
          (n) => !n.handledAt && n.status === 'PENDING' && Date.parse(n.dueAt) <= at.getTime(),
        )) {
        if (n.expiresAt && Date.parse(n.expiresAt) < at.getTime()) {
          store.put('notification', { ...n, status: 'CANCELLED' });
          continue;
        }
        if (device.currentSubjectId === n.subject.id) continue;
        const deliveries = store.list('delivery');
        if (
          deliveries.some(
            (d) =>
              d.notificationId === n.id &&
              (d.status === 'SENT' ||
                (d.status === 'CLAIMED' && Date.parse(d.leaseUntil) > at.getTime())),
          )
        )
          continue;
        const sentToday = deliveries
          .filter(
            (d) =>
              d.status === 'SENT' ||
              (d.status === 'CLAIMED' && Date.parse(d.leaseUntil) > at.getTime()),
          )
          .filter((d) => localClock(new Date(d.createdAt), policy.timezone).day === clock.day)
          .map((d) => s.require('notification', d.notificationId));
        const count = sentToday.filter((x) => x.category === n.category).length;
        if (n.category === 'OPPORTUNITY' && count >= policy.opportunityLimit) continue;
        if (n.category === 'CLARIFICATION' && count >= policy.clarificationLimit) continue;
        if (
          n.suppressionKey &&
          deliveries.some(
            (d) =>
              d.status === 'SENT' &&
              Date.parse(d.createdAt) > at.getTime() - 7 * 86400000 &&
              s.require('notification', d.notificationId).suppressionKey === n.suppressionKey,
          )
        )
          continue;
        const delivery = store.put('delivery', {
          ...meta(),
          createdAt: at.toISOString(),
          notificationId: n.id,
          deviceId,
          channel: 'WINDOWS',
          status: 'CLAIMED',
          leaseUntil: new Date(at.getTime() + 30000).toISOString(),
        });
        output.push({ notification: n, delivery });
      }
      return output;
    });
  }
  acknowledge(id: string, deviceId: string, sent: boolean) {
    const s = this.service;
    return s.store.transaction(() => {
      const d = s.require('delivery', id);
      if (d.deviceId !== deviceId) throw new Error('设备不匹配');
      const saved = s.store.put('delivery', { ...d, status: sent ? 'SENT' : 'FAILED' });
      if (sent) {
        const n = s.require('notification', d.notificationId);
        s.store.put('notification', { ...n, status: 'DELIVERED' });
      }
      return saved;
    });
  }
  deadlines(at = new Date()) {
    const s = this.service;
    for (const offer of s.store
      .list('offer')
      .filter((o) => o.decision === 'UNDECIDED' && o.conditions.deadline.status === 'known')) {
      const deadline =
        offer.conditions.deadline.status === 'known' ? offer.conditions.deadline.value : '';
      const left = Date.parse(deadline) - at.getTime();
      if (left <= 0) {
        s.store.put('offer', { ...offer, decision: 'EXPIRED' });
        s.closeCards('offer', offer.id);
        s.makeOfferCard(s.require('offer', offer.id));
        continue;
      }
      for (const hours of [24, 2]) {
        if (left > hours * 3600000) continue;
        const eventKey = `deadline:${offer.id}:${deadline}:${hours}`;
        if (s.store.list('notification').some((n) => n.eventKey === eventKey)) continue;
        s.store.put('notification', {
          ...meta(),
          eventKey,
          category: 'DEADLINE',
          subject: { kind: 'offer', id: offer.id, version: offer.version },
          title: `${offer.title} · ${hours} 小时内答复`,
          status: 'PENDING',
          dueAt: at.toISOString(),
          expiresAt: deadline,
        });
      }
    }
  }
}
