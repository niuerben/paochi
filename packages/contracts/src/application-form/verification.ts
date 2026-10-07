import { z } from 'zod';
import { id, date } from '../common/index.js';
import { browserApplicationBindingSchema, materialVersionSchema, submissionEvidenceSchema } from './index.js';

export const verificationRequestSchema = z.object({
  challengeId: id, operationId: id, code: z.string().min(1).max(128),
}).strict();
export const verificationRecordSchema = z.object({
  id, submissionOperationId: id, reviewId: id, binding: browserApplicationBindingSchema,
  material: materialVersionSchema, phase: z.enum(['WAITING', 'CLAIMED', 'CLICKED', 'UNKNOWN', 'FINISHED']),
  requestOperationId: id.optional(), executor: id.optional(),
});
export const manualSubmissionSchema = z.object({
  id, reviewId: id, binding: browserApplicationBindingSchema, checkedAt: date,
  source: z.literal('BROWSER_MANUAL'), status: z.literal('SUCCEEDED'),
  evidence: z.array(submissionEvidenceSchema).min(1).max(20),
}).refine(value => value.evidence.every(e => e.kind === 'CONFIRMATION_PAGE' || e.kind === 'SITE_RECEIPT'));
