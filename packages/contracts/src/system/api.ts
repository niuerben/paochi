import { z } from 'zod';
import { date, id, subject } from '../foundations/common.js';
import { offerSchema, recommendationSchema } from '../career/index.js';
import { schemas } from '../foundations/registry.js';
import { interviewCampaignSchema, interviewMasterySchema, interviewQuestionSchema } from './web.js';
import { modelConfigurationInput as sharedModelConfigurationInput } from './model-config.js';
export const interviewSourceSchema = z.enum(['nowcoder', 'juejin', 'github', 'zcmima', 'manual']);
export const fetchInterviewInput = z.object({ company: z.string().trim().min(1), jobTitle: z.string().trim().min(1), sources: z.array(interviewSourceSchema).optional(), forceRefresh: z.boolean().optional(), runtimeType: z.enum(['paochi', 'codex']).optional(), modelSlug: z.string().trim().min(1).optional(), reasoningEffort: z.enum(['low', 'medium', 'high']).optional() });
export const updateInterviewMasteryInput = z.object({ mastery: interviewMasterySchema });
export const importInterviewInput = z.object({ company: z.string().trim().min(1), jobTitle: z.string().trim().min(1), url: z.string().url().optional(), title: z.string().optional(), rawText: z.string().trim().min(1) });
export const interviewBankOutput = z.object({ campaigns: z.array(interviewCampaignSchema), questions: z.array(interviewQuestionSchema) });
export const fetchInterviewOutput = z.object({ campaign: interviewCampaignSchema, postsImported: z.number().int().nonnegative(), sourceStats: z.record(z.string(), z.object({ fetched: z.number().int().nonnegative(), accepted: z.number().int().nonnegative().optional(), error: z.string().optional() })) });
export const updatePreferenceInput = z.object({ promptText: z.string().trim().min(1).max(10000) });
export const updateResumeInput = z.object({ content: z.string().trim().min(1).max(30000) });
export const importJobInput = z.object({
  title: z.string().trim().min(1).max(200),
  company: z.string().max(200),
  text: z.string().trim().min(1).max(50000),
  url: z.string().url().optional(),
  location: z.string().optional(),
  salary: z.string().optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
});
export const jobsPageSchema = z.object({
  items: z.array(schemas.job),
  total: z.number().int().nonnegative(),
  openCount: z.number().int().nonnegative(),
  closedCount: z.number().int().nonnegative(),
});
export const cruiseSettingsSchema = z.object({
  quietModeEnabled: z.boolean(),
  quietStart: z.number().int().min(0).max(23),
  quietEnd: z.number().int().min(0).max(23),
  enabled: z.boolean(),
  scheduledSearch: z.boolean(),
  autoFilterLowMatch: z.boolean(),
  prebuildResume: z.boolean(),
  autoFollowUp: z.boolean(),
});
export const cruiseSettingsUpdateInput = cruiseSettingsSchema.partial();
export const cruiseTriggerInput = z.object({
  reason: z.string().max(200).optional(),
});
export const cruiseTriggerOutput = z.object({
  pushedCount: z.number().int().nonnegative(),
  skippedCompanies: z.array(z.string()),
  deferredQuietMode: z.boolean().optional(),
  locked: z.boolean().optional(),
});
export const dislikeInput = z.object({
  jobIds: z.array(z.string().min(1)).min(1),
  reason: z.string().max(500).optional(),
});
export const dislikeOutput = z.object({
  dismissedCount: z.number().int().nonnegative(),
  pendingSignals: z.number().int().nonnegative(),
  threshold: z.number().int().positive(),
  rewritten: z.boolean(),
  preference: schemas.preference,
});
export const recommendationItemSchema = recommendationSchema.extend({
  job: schemas.job.optional(),
});
export const resumeLibraryItemSchema = z.object({
  id: id,
  fileName: z.string().min(1).max(200),
  fileSizeBytes: z.number().int().nonnegative(),
  hasPdf: z.boolean(),
  direction: z.string().max(80),
  score: z.number().int().min(0).max(100),
  summary: z.string().max(1000),
  fitRoles: z.array(z.string()).default([]),
  targetCompanies: z.string().max(300).default(''),
  tags: z.array(z.string()).default([]),
  content: z.string().max(30000),
  sortOrder: z.number().int().nonnegative(),
  isPrimary: z.boolean(),
  createdAt: date,
  updatedAt: date,
});
export type ResumeLibraryItem = z.infer<typeof resumeLibraryItemSchema>;
export const resumeReorderInput = z.object({
  orderedIds: z.array(id).min(1),
});
export const resumeCompareInput = z.object({
  resumeIds: z.tuple([id, id]),
});
export const resumeCompareOutput = z.object({
  resumeA: resumeLibraryItemSchema,
  resumeB: resumeLibraryItemSchema,
  summary: z.string(),
  differences: z.array(z.string()),
  recommendation: z.string(),
});
export type ResumeCompareOutput = z.infer<typeof resumeCompareOutput>;
export const messageInput = z.object({
  runtimeType: z.enum(['paochi', 'codex']).optional(),
  modelSlug: z.string().trim().min(1).optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  text: z.string().trim().min(1).max(10000),
  subject: subject.optional(),
});
export const offerInput = offerSchema
  .pick({ title: true, conditions: true, evidence: true })
  .extend({
    title: z.string().trim().min(1).max(200),
    evidence: z.string().trim().min(1).max(30000),
  });
export const followUpInput = z.object({
  status: z.enum(['APPLIED', 'TEST', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN']),
  evidence: z.string().trim().min(1).max(10000),
});
export const stateSchema = z.object({
  preference: schemas.preference,
  resume: schemas.resume,
  jobs: z.array(schemas.job),
  opportunities: z.array(schemas.opportunity),
  preparations: z.array(schemas.preparation),
  artifacts: z.array(schemas.artifact),
  applications: z.array(schemas.application),
  offers: z.array(schemas.offer),
  cards: z.array(schemas.card),
  responses: z.array(schemas.response),
  sessions: z.array(schemas.session),
  messages: z.array(schemas.message),
  tasks: z.array(schemas.task),
  runs: z.array(schemas.run),
  notifications: z.array(schemas.notification),
  policy: schemas.policy,
  triggers: z.array(schemas.triggerRule),
  sources: z.array(schemas.source),
  usage: z.array(schemas.usage),
  modelConfigured: z.boolean(),
  modelReady: z.boolean().optional(),
  modelError: z.string().optional(),
});
export type State = z.infer<typeof stateSchema>;
export const modelConfigurationInput = sharedModelConfigurationInput;
/* legacy export remains above */
/*
  key: z.string().trim().min(1).max(4096),
  model: z.string().trim().min(1).max(200),
  baseUrl: z
    .string()
    .url()
    .max(1000)
    .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol)),
  protocol: z.enum(['Response', 'Chat-Completetions', 'Anthropic Messeages']).optional(),
});
*/
export type ModelConfiguration = z.infer<typeof modelConfigurationInput>;

// Connection requests deliberately retain their existing non-command shapes.
export const bootstrapInput = z.object({ kind: z.enum(['WEB', 'WINDOWS']).default('WEB') });
export const pairInput = z.object({
  code: z.string(),
  name: z.string().max(100),
  kind: z.enum(['WEB', 'WINDOWS']).default('WEB'),
});
export const deviceConnectionOutput = z.object({ token: z.string().min(1), deviceId: id });
export const pairCodeOutput = z.object({ code: z.string().regex(/^\d{6}$/), expiresAt: date });
export const deliveryAcknowledgeInput = z.object({ sent: z.boolean() });

export const authCredentialsInput = z.object({
  username: z.string().trim().min(2).max(50),
  password: z.string().min(6).max(128),
});
export type AuthCredentialsInput = z.infer<typeof authCredentialsInput>;

export const authUserSchema = z.object({
  id,
  username: z.string().min(2).max(50),
  createdAt: date,
});
export type AuthUser = z.infer<typeof authUserSchema>;




import {
  formAnswerTextSchema,
  formQuestionsInput,
  materialTargetSchema,
  structuredArtifactSchema,
  resumeExportInput,
  resumeExportOutput,
  formFieldCopyOutput,
} from '../career/materials.js';

/** Proposed routes, not part of apiOutputs until implemented and activated. */
export const materialApiContracts = {
  'POST preparations/:id/form-questions': { input: formQuestionsInput, output: schemas.task },
  'POST material-field-proposals/:id/respond': {
    input: z.object({ confirmed: z.boolean() }),
    output: z.union([structuredArtifactSchema, z.object({ rejected: z.literal(true) })]),
  },
  'POST artifacts/:id/form-fields/:fieldId/edit': {
    input: z.object({ fieldVersion: z.number().int().positive(), answer: formAnswerTextSchema }),
    output: structuredArtifactSchema,
  },
  'POST artifacts/:id/resume/edit': {
    input: z.object({
      resumeVersion: z.number().int().positive(),
      resumeText: z.string().max(30000),
    }),
    output: structuredArtifactSchema,
  },
  'POST artifacts/:id/confirm': {
    input: z.object({ target: materialTargetSchema, confirmed: z.literal(true) }),
    output: structuredArtifactSchema,
  },
  'POST artifacts/:id/resume/export': { input: resumeExportInput, output: resumeExportOutput },
  'GET artifacts/:id/form-fields/:fieldId/copy': { output: formFieldCopyOutput },
} as const;



import { apiResultSchema } from '../foundations/common.js';
import { eventSchema } from '../system/events.js';
import { applicationUrlSchema } from '../career/sources.js';

export const publicDeviceSchema = schemas.device.omit({ tokenHash: true });
export const preparationOpenOutput = z.object({ preparation: schemas.preparation, url: applicationUrlSchema });
export const interactionRespondOutput = z.union([
  schemas.preparation,
  schemas.opportunity,
  schemas.card,
  schemas.application,
  schemas.offer,
  schemas.preference,
  schemas.resume,
  schemas.task,
  z.object({ dismissed: z.literal(true) }),
]);

/** Intent-specific validation must accompany the route-level union. */
export const interactionOutputs = {
  prepare: schemas.preparation,
  like: z.union([schemas.card, schemas.opportunity]),
  later: z.union([schemas.card, schemas.opportunity]),
  dislike: schemas.opportunity,
  explain: schemas.task,
  clarify_once: schemas.task,
  clarify_global: schemas.task,
  clarify_no: schemas.task,
  revise_material: schemas.task,
  confirm_material: schemas.preparation,
  cancel_preparation: schemas.preparation,
  confirm_applied: schemas.application,
  confirm_follow_up: schemas.application,
  confirm_proposal: schemas.preference,
  reject_proposal: schemas.preference,
  offer_like: schemas.offer,
  offer_dislike: schemas.offer,
  offer_mixed: schemas.offer,
  offer_accept: schemas.offer,
  offer_decline: schemas.offer,
  offer_consider: schemas.offer,
  dismiss: z.object({ dismissed: z.literal(true) }),
  TEXT_ONLY: schemas.task,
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
  'GET auth/me': z.object({ user: authUserSchema.nullable() }),
  'POST auth/register': z.object({ user: authUserSchema }),
  'POST auth/login': z.object({ user: authUserSchema }),
  'POST auth/logout': z.object({ loggedOut: z.literal(true) }),
  'GET system/state': stateSchema,
  'GET sync': z.array(syncEventOutput),
  'GET devices': z.array(publicDeviceSchema),
  'GET preference': schemas.preference,
  'GET resume': schemas.resume,
  'GET resumes': z.array(resumeLibraryItemSchema),
  'POST resumes/upload': resumeLibraryItemSchema,
  'POST resumes/reorder': z.array(resumeLibraryItemSchema),
  'POST resumes/:id/primary': z.array(resumeLibraryItemSchema),
  'DELETE resumes/:id': z.object({
    deleted: z.literal(true),
    resumes: z.array(resumeLibraryItemSchema),
  }),
  'POST resumes/compare': resumeCompareOutput,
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
  'POST preference/update': schemas.preference,
  'POST resume/update': schemas.resume,
  'POST jobs/import': schemas.job,
  'POST opportunities/:id/feedback': z.union([schemas.opportunity, schemas.preparation]),
  'POST opportunities/:id/prepare': schemas.preparation,
  'POST interactions/:id/respond': interactionRespondOutput,
  'POST artifacts/:id/edit': schemas.artifact,
  'POST preparations/:id/open': preparationOpenOutput,
  'POST applications/:id/follow-up': schemas.application,
  'POST applications/:id/offers': schemas.offer,
  'POST sessions/messages': schemas.task,
  'POST tasks/:id/cancel': schemas.task,
  'POST tasks/:id/retry': schemas.task,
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
  'GET jobs': jobsPageSchema,
  'GET interviews': interviewBankOutput,
  'POST interviews/fetch': fetchInterviewOutput,
  'PATCH interviews/questions/:id/mastery': interviewQuestionSchema,
  'POST interviews/import': interviewCampaignSchema,
  'GET jobs/:id': schemas.job,
  'GET recommendations': z.array(recommendationItemSchema),
  'POST recommendations/dislike': dislikeOutput,
  'GET cruise/settings': cruiseSettingsSchema,
  'POST cruise/settings': cruiseSettingsSchema,
  'POST cruise/trigger': cruiseTriggerOutput,
  'GET opportunities': z.array(schemas.opportunity),
  'GET opportunities/:id': schemas.opportunity,
  'GET preparations': z.array(schemas.preparation),
  'GET preparations/:id': schemas.preparation,
  'GET artifacts': z.array(schemas.artifact),
  'GET artifacts/:id': schemas.artifact,
  'GET applications': z.array(schemas.application),
  'GET applications/:id': schemas.application,
  'GET offers': z.array(schemas.offer),
  'GET offers/:id': schemas.offer,
  'GET sessions': z.array(schemas.session),
  'GET sessions/:id': schemas.session,
  'GET tasks': z.array(schemas.task),
  'GET tasks/:id': schemas.task,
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




import { formFieldsProposalSchema } from '../career/materials.js';
import {
  observedApplicationReviewSchema,
  applicationSubmissionResultSchema,
} from '../infrastructure/automation/form.js';
import { submissionReviewCardSchema } from '../infrastructure/automation/interaction.js';


import { submissionAuthorizationSchema } from '../infrastructure/automation/form.js';
import { applicationRevalidationReceiptSchema } from '../infrastructure/automation/form.js';
import { manualSubmissionSchema } from '../infrastructure/automation/form.js';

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
  'POST preparations/:id/resume-browser': z.object({ resumed: z.literal(true) }),
  'POST preparations/:id/verification': applicationSubmissionResultSchema,
  'POST preparations/:id/verify-browser-submission': z.union([applicationSubmissionResultSchema, manualSubmissionSchema,
    z.object({ status: z.literal('UNKNOWN'), reason: z.string() })]),
};


