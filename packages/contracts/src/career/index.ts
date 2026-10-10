import { z } from 'zod';
import { base, date, id, known, subject, scope } from '../foundations/common.js';

export { scope };

export const evidenceSchema = base.extend({
  source: z.enum(['USER', 'PROFILE_TEXT', 'FEEDBACK', 'MODEL']),
  text: z.string().max(30000),
  subjectId: z.string().optional(),
  scope,
  revoked: z.boolean().default(false),
});

export const profileEntrySchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  kind: z.enum(['fact', 'capability', 'soft_preference', 'hard_constraint', 'goal']),
  confirmed: z.boolean(),
  scope,
  evidenceIds: z.array(id),
  strength: z.number().min(-1).max(1).default(0),
  confidence: z.enum(['unknown', 'confirmed', 'supported']).default('unknown'),
});

export const profileSchema = base.extend({
  text: z.string().max(30000),
  entries: z.array(profileEntrySchema),
});

export const jobSchema = base.extend({
  title: z.string().min(1),
  company: z.string(),
  location: known(z.string()),
  salary: known(z.string()),
  text: z.string().min(1).max(50000),
  url: z.string().url().optional(),
  sourceId: z.string(),
  sourceKey: z.string(),
  contentHash: z.string(),
});

export const assessmentSchema = z.object({
  reasons: z.array(z.string()).max(8),
  gaps: z.array(z.string()).max(8),
  unknowns: z.array(z.string()).max(8),
  evidenceIds: z.array(id),
  value: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  summary: z.string().max(3000),
});

export const opportunitySchema = base.extend({
  jobId: id,
  jobVersion: z.number().int().positive(),
  profileVersion: z.number().int().positive(),
  assessment: assessmentSchema,
  interest: z.enum(['UNKNOWN', 'LIKE', 'DISLIKE']),
  handling: z.enum(['NEW', 'LATER', 'PREPARING', 'ARCHIVED']),
});

export const feedbackSchema = base.extend({
  subject,
  interest: z.enum(['UNKNOWN', 'LIKE', 'DISLIKE']),
  handling: z.string().optional(),
  reasons: z.array(z.string()),
  text: z.string(),
  scope,
  revoked: z.boolean(),
});

export const preparationSchema = base.extend({
  opportunityId: id,
  jobId: id,
  jobVersion: z.number(),
  profileVersion: z.number(),
  status: z.enum([
    'QUEUED',
    'PREPARING',
    'NEEDS_REVIEW',
    'READY',
    'AWAITING_CONFIRMATION',
    'COMPLETED',
    'CANCELLED',
    'FAILED',
  ]),
  artifactId: id.optional(),
});

export const artifactSchema = base.extend({
  preparationId: id,
  text: z.string().max(30000),
  evidenceIds: z.array(id),
  missing: z.array(z.string()),
  status: z.enum(['DRAFT', 'CONFIRMED']),
});

export const applicationSchema = base.extend({
  preparationId: id,
  jobId: id,
  status: z.enum(['APPLIED', 'TEST', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN']),
  evidence: z.string(),
  history: z.array(z.object({ status: z.string(), text: z.string(), at: date })),
});

export const offerSchema = base.extend({
  applicationId: id,
  title: z.string(),
  conditions: z.object({
    location: known(z.string()),
    salary: known(z.string()),
    salaryAmount: known(z.number().finite().nonnegative()).default({ status: 'unknown' }),
    currency: known(z.string()),
    period: known(z.string()),
    workMode: known(z.string()),
    startDate: known(z.string()),
    deadline: known(date),
  }),
  attitude: z.enum(['UNRATED', 'LIKE', 'DISLIKE', 'MIXED']),
  decision: z.enum(['UNDECIDED', 'ACCEPTED', 'DECLINED', 'EXPIRED']),
  reasons: z.array(z.string()),
  evidence: z.string(),
});

export const proposalSchema = base.extend({
  profileVersion: z.number(),
  entries: z.array(profileEntrySchema),
  reason: z.string(),
  status: z.enum(['OPEN', 'CONFIRMED', 'REJECTED', 'REVERTED']),
  previousEntries: z.array(profileEntrySchema).optional(),
  committedVersion: z.number().optional(),
});

export type Profile = z.infer<typeof profileSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Job = z.infer<typeof jobSchema>;
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Preparation = z.infer<typeof preparationSchema>;
export type Offer = z.infer<typeof offerSchema>;

