import { z } from 'zod';
import { base, date, id, subject } from '../foundations/common.js';
export const policySchema = base.extend({
  timezone: z.string(),
  quietStart: z.number().int().min(0).max(23),
  quietEnd: z.number().int().min(0).max(23),
  opportunityLimit: z.number().int().min(0).max(20),
  clarificationLimit: z.number().int().min(0).max(20),
  paused: z.boolean(),
});
export const notificationSchema = base.extend({
  eventKey: z.string(),
  category: z.enum(['OPPORTUNITY', 'CLARIFICATION', 'PROGRESS', 'DEADLINE']),
  subject,
  title: z.string(),
  cardId: id.optional(),
  status: z.enum(['PENDING', 'DELIVERED', 'CANCELLED']),
  seenAt: date.optional(),
  handledAt: date.optional(),
  dueAt: date,
  expiresAt: date.optional(),
  suppressionKey: z.string().optional(),
});
export const deliverySchema = base.extend({
  notificationId: id,
  deviceId: id,
  channel: z.literal('WINDOWS'),
  status: z.enum(['CLAIMED', 'SENT', 'FAILED']),
  leaseUntil: date,
});
export const triggerRuleSchema = base.extend({
  kind: z.enum(['SOURCE', 'DEADLINE']),
  enabled: z.boolean(),
  intervalMs: z.number().positive(),
  nextAt: date,
});
export const triggerOccurrenceSchema = base.extend({
  key: z.string(),
  kind: z.string(),
  workItemId: id.optional(),
});
export const sourceSchema = base.extend({
  board: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  lastCheckedAt: date.optional(),
  lastSuccessAt: date.optional(),
  error: z.string().optional(),
  jobCount: z.number().int().nonnegative(),
});
export const deviceSchema = base.extend({
  name: z.string().max(100),
  kind: z.enum(['WEB', 'WINDOWS']),
  tokenHash: z.string(),
  revoked: z.boolean(),
  lastSeenAt: date,
  currentSubjectId: z.string().optional(),
});
export const eventSchema = z.object({
  cursor: z.number(),
  type: z.string(),
  entityKind: z.string(),
  entityId: z.string(),
  at: date,
  data: z.unknown(),
});
export type DomainEvent = z.infer<typeof eventSchema>;


