import { z } from 'zod';
import { stateSchema } from './index.js';
import { structuredArtifactSchema, formFieldsProposalSchema } from '../materials/index.js';
import {
  observedApplicationReviewSchema,
  applicationSubmissionResultSchema,
} from '../application-form/index.js';
import { submissionReviewCardSchema } from '../interaction/application-form.js';
import { materialApiContracts } from './materials.js';
import { apiOutputs, interactionRespondOutput } from './outputs.js';
import { submissionAuthorizationSchema } from '../application-form/index.js';
import { applicationRevalidationReceiptSchema } from '../application-form/revalidation.js';
import { manualSubmissionSchema } from '../application-form/verification.js';

export const applicationV2StateSchema = z.object({
  activation: z.literal('ACTIVE'),
  materials: z.array(structuredArtifactSchema),
  proposals: z.array(formFieldsProposalSchema),
  reviews: z.array(observedApplicationReviewSchema),
  cards: z.array(submissionReviewCardSchema),
  results: z.array(applicationSubmissionResultSchema),
  manualSubmissions: z.array(manualSubmissionSchema).default([]),
  revalidations: z.array(applicationRevalidationReceiptSchema).default([]),
  reviewValidity: z
    .array(
      z.object({
        reviewId: z.string().uuid(),
        authorizationId: z.string().uuid().optional(),
        effectiveExpiresAt: z.iso.datetime(),
        status: z.enum(['CURRENT', 'RENEWED', 'REVALIDATION_REQUIRED']),
      }),
    )
    .default([]),
});
export const activatedStateSchema = stateSchema.extend({
  applicationV2: applicationV2StateSchema.optional(),
});
export type ActivatedState = z.infer<typeof activatedStateSchema>;
export const applicationV2ApiOutputs = {
  ...apiOutputs,
  ...Object.fromEntries(
    Object.entries(materialApiContracts).map(([route, contract]) => [route, contract.output]),
  ),
  'GET system/state': activatedStateSchema,
  'POST interactions/:id/respond': z.union([
    interactionRespondOutput,
    submissionAuthorizationSchema,
  ]),
  'POST tasks/:id/resume-browser': z.object({ resumed: z.literal(true) }),
  'POST tasks/:id/verification': applicationSubmissionResultSchema,
  'POST tasks/:id/verify-browser-submission': z.union([applicationSubmissionResultSchema, manualSubmissionSchema,
    z.object({ status: z.literal('UNKNOWN'), reason: z.string() })]),
};
