import { z } from 'zod';
import { base, date, id, subject } from '../common/index.js';
import { scope } from '../domain/career.js';
import { cardOptionPolicy, confirmationIntents } from '../policies/boundaries.js';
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
  'cancel_task',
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
  workItemId: id.optional(),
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
