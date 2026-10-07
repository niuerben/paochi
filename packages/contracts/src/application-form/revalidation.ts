import { z } from 'zod';
import { id, date } from '../common/index.js';
import { submissionRevalidationSchema } from './index.js';

export const applicationReviewPolicy = {
  validityMs: 24 * 60 * 60 * 1000,
  expiredAuthorization: 'REVALIDATE_UNCHANGED',
} as const;

/** Server-created evidence of unchanged content; never accepted from tool input. */
export const applicationRevalidationReceiptSchema = z
  .object({
    id,
    reviewId: id,
    authorizationId: id,
    observationId: id,
    contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
    validatedAt: date,
    expiresAt: date,
  })
  .superRefine((receipt, ctx) => {
    if (
      Date.parse(receipt.expiresAt) !==
      Date.parse(receipt.validatedAt) + applicationReviewPolicy.validityMs
    )
      ctx.addIssue({ code: 'custom', message: 'APPLICATION_REVALIDATION_REQUIRED' });
  });

/** The strict frozen gate remains the default; a matching server receipt extends freshness only. */
export const renewedSubmissionRevalidationSchema = z
  .object({
    review: submissionRevalidationSchema.shape.review,
    observation: submissionRevalidationSchema.shape.observation,
    authorization: submissionRevalidationSchema.shape.authorization,
    currentBinding: submissionRevalidationSchema.shape.currentBinding,
    currentMaterial: submissionRevalidationSchema.shape.currentMaterial,
    currentFormSnapshotId: id,
    now: date,
    receipt: applicationRevalidationReceiptSchema,
    contentDigest: z.string(),
  })
  .superRefine((input, ctx) => {
    const { receipt, review, authorization, observation } = input;
    if (
      receipt.reviewId !== review.id ||
      receipt.authorizationId !== authorization.id ||
      receipt.observationId !== observation.observationId ||
      receipt.contentDigest !== input.contentDigest ||
      Date.parse(receipt.validatedAt) < Date.parse(observation.observedAt) ||
      Date.parse(receipt.validatedAt) < Date.parse(authorization.confirmedAt) ||
      Date.parse(receipt.validatedAt) > Date.parse(input.now) ||
      Date.parse(receipt.expiresAt) <= Date.parse(input.now)
    ) {
      ctx.addIssue({ code: 'custom', message: 'APPLICATION_REVALIDATION_REQUIRED' });
      return;
    }
    // Keep every frozen identity, value and post-confirmation check. Only effective expiry changes.
    const result = submissionRevalidationSchema.safeParse({
      ...input,
      review: { ...review, expiresAt: receipt.expiresAt },
      authorization: { ...authorization, expiresAt: receipt.expiresAt },
    });
    if (!result.success)
      for (const issue of result.error.issues)
        ctx.addIssue({ code: 'custom', message: issue.message });
  });
