import { z } from 'zod';
import { id, date } from '../common/index.js';
import { cardSchema, respondInput } from './index.js';
import { materialVersionSchema, submissionAuthorizationSchema } from '../application-form/index.js';

/** Isolated v2 definitions; do not add the intent to live v1 intent/output registries. */
export const submissionIntentSchema = z.literal('authorize_submission');
export const submissionReviewCardSchema = cardSchema.extend({
  workItemId: id,
  subject: z.object({ kind: z.literal('task'), id, version: z.number().int().positive() }),
  kind: z.literal('review'),
  expiresAt: date,
  payload: z.object({ reviewId: id, material: materialVersionSchema }),
  options: z.array(z.object({
    id: z.string().trim().min(1),
    label: z.string().trim().min(1),
    intent: z.enum(['authorize_submission', 'revise_material', 'cancel_task']),
    requiresConfirmation: z.boolean(),
  })).min(1).max(8),
}).superRefine((card, ctx) => {
  if (new Set(card.options.map((option) => option.id)).size !== card.options.length ||
      card.options.filter((option) => option.intent === 'authorize_submission').length !== 1 ||
      card.options.some((option) => option.requiresConfirmation !== (option.intent === 'authorize_submission')))
    ctx.addIssue({ code: 'custom', message: 'INVALID_CARD' });
});
/** Application resolves the card and review; clients still send only respondInput. */
export const submissionAuthorizationInteractionSchema = z.object({
  card: submissionReviewCardSchema,
  input: respondInput,
  currentReviewId: id,
  currentMaterial: materialVersionSchema,
  currentTaskId: id,
  currentTaskVersion: z.number().int().positive(),
  submittedAt: date,
}).superRefine((input, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (input.card.status !== 'OPEN') fail('CARD_CLOSED');
  if (Date.parse(input.submittedAt) >= Date.parse(input.card.expiresAt)) fail('CARD_EXPIRED');
  const option = input.card.options.find((option) => option.id === input.input.optionId);
  if (!option || option.intent !== 'authorize_submission') fail('SUBMISSION_AUTHORIZATION_REQUIRED');
  if (!input.input.confirmed) fail('CONFIRMATION_REQUIRED');
  if (input.input.text?.trim() && !input.card.acceptsText) fail('TEXT_NOT_ALLOWED');
  if (input.card.payload.reviewId !== input.currentReviewId || input.card.subject.id !== input.currentTaskId ||
      input.card.subject.version !== input.currentTaskVersion ||
      Object.keys(input.currentMaterial).some((key) =>
        input.currentMaterial[key as keyof typeof input.currentMaterial] !==
        input.card.payload.material[key as keyof typeof input.card.payload.material]))
    fail('APPLICATION_REVIEW_STALE');
});
export const submissionInteractionOutputs = { authorize_submission: submissionAuthorizationSchema } as const;
export const submissionInteractionPolicy = {
  activation: 'NEXT_IMPLEMENTATION_STAGE_ONLY',
  intent: 'authorize_submission',
  confirmation: 'EXPLICIT_OPTION_AND_CONFIRMED_TRUE_NEVER_TEXT_ONLY',
  authorization: 'APPLICATION_VALIDATES_REAL_RESPONSE_AND_CREATES_RECORD',
} as const;
