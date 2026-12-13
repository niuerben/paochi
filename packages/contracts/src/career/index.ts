import { z } from 'zod';
import { base, date, id, known, subject, scope } from '../foundations/common.js';

export { scope };
export * from './jobs.js';
export * from './company.js';
export * from './recommendations.js';

export const preferenceSchema = base.extend({
  promptText: z.string().max(10000),
});

export const resumeSchema = base.extend({
  content: z.string().max(30000),
  isActive: z.boolean().default(true),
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

export type Preference = z.infer<typeof preferenceSchema>;
export type Resume = z.infer<typeof resumeSchema>;
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Preparation = z.infer<typeof preparationSchema>;
export type Offer = z.infer<typeof offerSchema>;

