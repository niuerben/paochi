import { z } from 'zod';
import { base, date, id, subject } from '../common/index.js';
import { scope } from '../domain/career.js';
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
