import { z } from 'zod';
import { base, date, id, subject, scope } from '../foundations/common.js';
import { cardOptionPolicy, confirmationIntents } from '../foundations/policies.js';
export const intentSchema = z.enum([
  'prepare',
  'later',
  'dislike',
  'like',
  'explain',
  'clarify_once',
  'clarify_global',
  'clarify_no',
  'dismiss',
  'confirm_material',
  'revise_material',
  'cancel_preparation',
  'confirm_applied',
  'offer_like',
  'offer_dislike',
  'offer_mixed',
  'offer_accept',
  'offer_decline',
  'offer_consider',
  'confirm_proposal',
  'reject_proposal',
  'confirm_follow_up',
]);
export const cardSchema = base.extend({
  sessionId: id,
  taskId: id.optional(),
  subject,
  kind: z.enum(['choice', 'clarification', 'review', 'confirmation']),
  title: z.string().max(300),
  explanation: z.string().max(5000),
  options: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        intent: intentSchema,
        requiresConfirmation: z.boolean(),
      }),
    )
    .min(1)
    .max(8),
  acceptsText: z.boolean(),
  status: z.enum(['OPEN', 'ANSWERED', 'DISMISSED', 'STALE', 'CANCELLED']),
  expiresAt: date.optional(),
  payload: z.record(z.string(), z.unknown()),
});
export const responseSchema = base.extend({
  cardId: id,
  cardVersion: z.number().int().positive().optional(),
  optionId: z.string().optional(),
  text: z.string().max(10000).optional(),
  scope: scope.optional(),
  operationId: id,
});
export const respondInput = z
  .object({
    optionId: z.string().optional(),
    text: z.string().max(10000).optional(),
    scope: scope.optional(),
    confirmed: z.boolean().default(false),
  })
  .refine((v) => !!v.optionId || !!v.text?.trim(), '请选择选项或填写文字');
export type Card = z.infer<typeof cardSchema>;

/** New card generation boundary; historical cardSchema stays readable. */
export const newCardSchema = cardSchema.superRefine((card, context) => {
  const key = card.kind === 'clarification' ? 'clarification' : `${card.subject.kind}:${card.kind}`;
  const allowed = Object.hasOwn(cardOptionPolicy, key)
    ? (cardOptionPolicy[key as keyof typeof cardOptionPolicy] as readonly string[])
    : [];
  const ids = new Set<string>();
  for (const [index, option] of card.options.entries()) {
    if (
      !option.id.trim() ||
      ids.has(option.id) ||
      !allowed.includes(option.intent) ||
      option.requiresConfirmation !==
        (confirmationIntents as readonly string[]).includes(option.intent)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'INVALID_CARD',
        path: ['options', index],
        params: { contractCode: 'INVALID_CARD' },
      });
    }
    ids.add(option.id);
  }
});

/** Server-resolved context validation; the HTTP request body remains respondInput. */
export const interactionSubmissionSchema = z
  .object({
    card: cardSchema,
    input: respondInput,
    submittedAt: date,
  })
  .superRefine(({ card, input, submittedAt }, context) => {
    const reject = (code: string) =>
      context.addIssue({
        code: 'custom',
        message: code,
        path: ['input'],
        params: { contractCode: code },
      });
    if (card.status !== 'OPEN') return reject('CARD_CLOSED');
    if (card.expiresAt && Date.parse(submittedAt) >= Date.parse(card.expiresAt))
      return reject('CARD_EXPIRED');
    const option = input.optionId
      ? card.options.find((value) => value.id === input.optionId)
      : undefined;
    if (input.optionId && !option) return reject('INVALID_OPTION');
    if (input.text?.trim() && !card.acceptsText) return reject('TEXT_NOT_ALLOWED');
    if (option?.requiresConfirmation && !input.confirmed) return reject('CONFIRMATION_REQUIRED');
  });





import { materialVersionSchema, submissionAuthorizationSchema } from '../automation/form.js';

/** Isolated v2 definitions; do not add the intent to live v1 intent/output registries. */
export const submissionIntentSchema = z.literal('authorize_submission');
export const submissionReviewCardSchema = cardSchema.extend({
  taskId: id,
  subject: z.object({ kind: z.literal('preparation'), id, version: z.number().int().positive() }),
  kind: z.literal('review'),
  expiresAt: date,
  payload: z.object({ reviewId: id, material: materialVersionSchema }),
  options: z.array(z.object({
    id: z.string().trim().min(1),
    label: z.string().trim().min(1),
    intent: z.enum(['authorize_submission', 'revise_material', 'cancel_preparation']),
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
  currentPreparationId: id,
  currentPreparationVersion: z.number().int().positive(),
  submittedAt: date,
}).superRefine((input, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (input.card.status !== 'OPEN') fail('CARD_CLOSED');
  if (Date.parse(input.submittedAt) >= Date.parse(input.card.expiresAt)) fail('CARD_EXPIRED');
  const option = input.card.options.find((option) => option.id === input.input.optionId);
  if (!option || option.intent !== 'authorize_submission') fail('SUBMISSION_AUTHORIZATION_REQUIRED');
  if (!input.input.confirmed) fail('CONFIRMATION_REQUIRED');
  if (input.input.text?.trim() && !input.card.acceptsText) fail('TEXT_NOT_ALLOWED');
  if (input.card.payload.reviewId !== input.currentReviewId || input.card.subject.id !== input.currentPreparationId ||
      input.card.subject.version !== input.currentPreparationVersion ||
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


