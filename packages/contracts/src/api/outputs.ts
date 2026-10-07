import { z } from 'zod';
import { apiResultSchema } from '../common/index.js';
import { schemas } from '../domain/index.js';
import { eventSchema } from '../events/index.js';
import { applicationUrlSchema } from '../sources/index.js';
import { deviceConnectionOutput, pairCodeOutput, stateSchema } from './index.js';

export const publicDeviceSchema = schemas.device.omit({ tokenHash: true });
export const taskOpenOutput = z.object({ task: schemas.task, url: applicationUrlSchema });
export const interactionRespondOutput = z.union([
  schemas.task,
  schemas.opportunity,
  schemas.card,
  schemas.application,
  schemas.offer,
  schemas.profile,
  schemas.proposal,
  schemas.workItem,
  z.object({ dismissed: z.literal(true) }),
]);

/** Intent-specific validation must accompany the route-level union. */
export const interactionOutputs = {
  prepare: schemas.task,
  like: z.union([schemas.card, schemas.opportunity]),
  later: z.union([schemas.card, schemas.opportunity]),
  dislike: schemas.opportunity,
  explain: schemas.workItem,
  clarify_once: schemas.workItem,
  clarify_global: schemas.workItem,
  clarify_no: schemas.workItem,
  revise_material: schemas.workItem,
  confirm_material: schemas.task,
  cancel_task: schemas.task,
  confirm_applied: schemas.application,
  confirm_follow_up: schemas.application,
  confirm_proposal: schemas.profile,
  reject_proposal: schemas.proposal,
  offer_like: schemas.offer,
  offer_dislike: schemas.offer,
  offer_mixed: schemas.offer,
  offer_accept: schemas.offer,
  offer_decline: schemas.offer,
  offer_consider: schemas.offer,
  dismiss: z.object({ dismissed: z.literal(true) }),
  TEXT_ONLY: schemas.workItem,
} as const;

// Event data is validated by entity kind, including device redaction; no untyped top-level DTO.
export const syncEventOutput = z.union(
  Object.entries(schemas).map(([kind, schema]) =>
    eventSchema.extend({
      entityKind: z.literal(kind),
      data: kind === 'device' ? publicDeviceSchema : schema,
    }),
  ),
);

/** Exact success data contracts, indexed by HTTP method and route template (without /api/v1). */
export const apiOutputs = {
  'GET system/health': z.object({
    ready: z.boolean(),
    modelConfigured: z.boolean(),
    processId: z.number().int().positive(),
    modelReady: z.boolean().optional(),
    modelError: z.string().optional(),
  }),
  'GET system/state': stateSchema,
  'GET sync': z.array(syncEventOutput),
  'GET devices': z.array(publicDeviceSchema),
  'GET profile': schemas.profile,
  'POST devices/bootstrap': deviceConnectionOutput,
  'POST devices/pair': deviceConnectionOutput,
  'POST devices/pair-code': pairCodeOutput,
  'POST devices/:id/revoke': publicDeviceSchema,
  'POST devices/presence': z.object({ updated: z.literal(true) }),
  'POST system/model': z.object({
    modelConfigured: z.boolean(),
    model: z.string(),
    baseUrl: z.string().url(),
    modelReady: z.boolean().optional(),
    modelError: z.string().optional(),
  }),
  'POST system/backup': z.object({ path: z.string().min(1) }),
  'POST profile/import': schemas.workItem,
  'POST profile/confirm': schemas.profile,
  'POST jobs/import': schemas.job,
  'POST opportunities/:id/feedback': z.union([schemas.opportunity, schemas.task]),
  'POST opportunities/:id/prepare': schemas.task,
  'POST interactions/:id/respond': interactionRespondOutput,
  'POST artifacts/:id/edit': schemas.artifact,
  'POST tasks/:id/open': taskOpenOutput,
  'POST applications/:id/follow-up': schemas.application,
  'POST applications/:id/offers': schemas.offer,
  'POST sessions/messages': schemas.workItem,
  'POST work-items/:id/cancel': schemas.workItem,
  'POST work-items/:id/retry': schemas.workItem,
  'POST profile/proposals/:id/undo': schemas.profile,
  'POST opportunities/feedback/:id/undo': schemas.feedback,
  'POST notifications/policy': schemas.policy,
  'POST notifications/:id/read': schemas.notification,
  'POST triggers/:id/update': schemas.triggerRule,
  'POST triggers/scan': schemas.source.refine(
    (value) => value.error === undefined,
    '扫描失败必须返回失败信封',
  ),
  'GET notifications/deliveries': z.array(
    z.object({ notification: schemas.notification, delivery: schemas.delivery }),
  ),
  'POST notifications/deliveries/:id': schemas.delivery,
  'GET jobs': z.array(schemas.job),
  'GET jobs/:id': schemas.job,
  'GET opportunities': z.array(schemas.opportunity),
  'GET opportunities/:id': schemas.opportunity,
  'GET tasks': z.array(schemas.task),
  'GET tasks/:id': schemas.task,
  'GET artifacts': z.array(schemas.artifact),
  'GET artifacts/:id': schemas.artifact,
  'GET applications': z.array(schemas.application),
  'GET applications/:id': schemas.application,
  'GET offers': z.array(schemas.offer),
  'GET offers/:id': schemas.offer,
  'GET sessions': z.array(schemas.session),
  'GET sessions/:id': schemas.session,
  'GET work-items': z.array(schemas.workItem),
  'GET work-items/:id': schemas.workItem,
  'GET runs': z.array(schemas.run),
  'GET runs/:id': schemas.run,
  'GET interactions': z.array(schemas.card),
  'GET interactions/:id': schemas.card,
  'GET notifications': z.array(schemas.notification),
  'GET notifications/:id': schemas.notification,
  'GET triggers': z.array(schemas.triggerRule),
  'GET triggers/:id': schemas.triggerRule,
} as const;
export type ApiOutputRoute = keyof typeof apiOutputs;
export const apiResponseSchema = (route: ApiOutputRoute) => apiResultSchema(apiOutputs[route]);
