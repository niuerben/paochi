import { z } from 'zod';
import { base, date, id, known, subject, workflow, scope } from './common.js';
export { scope };
export const evidenceSchema = base.extend({
  source: z.enum(['USER', 'PROFILE_TEXT', 'FEEDBACK', 'MODEL']),
  text: z.string().max(30000),
  subjectId: z.string().optional(),
  scope,
  revoked: z.boolean().default(false),
});
export const profileEntrySchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  kind: z.enum(['fact', 'capability', 'soft_preference', 'hard_constraint', 'goal']),
  confirmed: z.boolean(),
  scope,
  evidenceIds: z.array(id),
  strength: z.number().min(-1).max(1).default(0),
  confidence: z.enum(['unknown', 'confirmed', 'supported']).default('unknown'),
});
export const profileSchema = base.extend({
  text: z.string().max(30000),
  entries: z.array(profileEntrySchema),
});
export const jobSchema = base.extend({
  title: z.string().min(1),
  company: z.string(),
  location: known(z.string()),
  salary: known(z.string()),
  text: z.string().min(1).max(50000),
  url: z.string().url().optional(),
  sourceId: z.string(),
  sourceKey: z.string(),
  contentHash: z.string(),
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
export const taskSchema = base.extend({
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
  taskId: id,
  text: z.string().max(30000),
  evidenceIds: z.array(id),
  missing: z.array(z.string()),
  status: z.enum(['DRAFT', 'CONFIRMED']),
});
export const applicationSchema = base.extend({
  taskId: id,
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
export const proposalSchema = base.extend({
  profileVersion: z.number(),
  entries: z.array(profileEntrySchema),
  reason: z.string(),
  status: z.enum(['OPEN', 'CONFIRMED', 'REJECTED', 'REVERTED']),
  previousEntries: z.array(profileEntrySchema).optional(),
  committedVersion: z.number().optional(),
});
export type Profile = z.infer<typeof profileSchema>;
export type Job = z.infer<typeof jobSchema>;
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Task = z.infer<typeof taskSchema>;
export type Offer = z.infer<typeof offerSchema>;




export const sessionSchema = base.extend({
  subject,
  title: z.string(),
  summary: z.string(),
  summaryThrough: z.number().int().nonnegative(),
});
export const messageSchema = base.extend({
  sessionId: id,
  role: z.enum(['user', 'assistant', 'tool']),
  text: z.string().max(50000),
  workItemId: id.optional(),
});
export const workItemSchema = base.extend({
  sessionId: id,
  workflow,
  subject,
  reason: z.string(),
  payload: z.record(z.string(), z.unknown()),
  dedupeKey: z.string(),
  status: z.enum(['QUEUED', 'RUNNING', 'WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED']),
  generation: z.number().int(),
  attempts: z.number().int(),
  leaseUntil: date.optional(),
  lastRunId: id.optional(),
  checkpointId: id.optional(),
  error: z.string().optional(),
});
export const runSchema = base.extend({
  workItemId: id,
  sessionId: id,
  parentRunId: id.optional(),
  generation: z.number(),
  status: z.enum(['RUNNING', 'SUCCEEDED', 'WAITING_INPUT', 'FAILED', 'CANCELLED', 'INTERRUPTED']),
  modelCalls: z.number(),
  toolCalls: z.number(),
  finishedAt: date.optional(),
  error: z.string().optional(),
});
export const modelMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']),
  content: z.string().nullable(),
  tool_calls: z
    .array(
      z.object({
        id: z.string(),
        type: z.literal('function'),
        function: z.object({ name: z.string(), arguments: z.string() }),
      }),
    )
    .optional(),
  tool_call_id: z.string().optional(),
});
export const checkpointSchema = base.extend({
  workItemId: id,
  runId: id,
  messages: z.array(modelMessageSchema),
  context: z.string(),
  profileVersion: z.number(),
  phase: z.enum(['MODEL', 'TOOLS', 'WAITING_INPUT', 'DONE']),
  modelCalls: z.number(),
  toolCalls: z.number(),
  pendingCalls: z
    .array(z.object({ id: z.string(), name: z.string(), input: z.unknown() }))
    .default([]),
});
export const stepSchema = base.extend({
  runId: id,
  kind: z.enum(['MODEL_CALL', 'TOOL_CALL']),
  name: z.string(),
  status: z.enum(['STARTED', 'COMPLETED', 'FAILED']),
  input: z.unknown(),
  output: z.unknown().optional(),
});
export const toolExecutionSchema = base.extend({
  workItemId: id,
  callId: z.string(),
  name: z.string(),
  inputHash: z.string(),
  result: z.unknown(),
});
export const usageSchema = base.extend({
  runId: id,
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  attempt: z.number(),
  failed: z.boolean(),
});
export type WorkItem = z.infer<typeof workItemSchema>;
export type Run = z.infer<typeof runSchema>;
export type ModelMessage = z.infer<typeof modelMessageSchema>;
export type Checkpoint = z.infer<typeof checkpointSchema>;





import * as e from './events.js';
import { cardSchema, responseSchema } from './interaction.js';
export const schemas = {
  profile: profileSchema,
  evidence: evidenceSchema,
  job: jobSchema,
  opportunity: opportunitySchema,
  feedback: feedbackSchema,
  task: taskSchema,
  artifact: artifactSchema,
  application: applicationSchema,
  offer: offerSchema,
  proposal: proposalSchema,
  session: sessionSchema,
  message: messageSchema,
  workItem: workItemSchema,
  run: runSchema,
  checkpoint: checkpointSchema,
  step: stepSchema,
  toolExecution: toolExecutionSchema,
  usage: usageSchema,
  card: cardSchema,
  response: responseSchema,
  policy: e.policySchema,
  notification: e.notificationSchema,
  delivery: e.deliverySchema,
  triggerRule: e.triggerRuleSchema,
  triggerOccurrence: e.triggerOccurrenceSchema,
  source: e.sourceSchema,
  device: e.deviceSchema,
};
export type Kind = keyof typeof schemas;
export type Entities = { [K in Kind]: z.infer<(typeof schemas)[K]> };
export type Entity<K extends Kind> = Entities[K];

