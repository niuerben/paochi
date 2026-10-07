import { z } from 'zod';
import { date, id, subject } from '../common/index.js';
import { profileEntrySchema, offerSchema } from '../domain/career.js';
import { schemas } from '../domain/index.js';
export const importProfileInput = z.object({ text: z.string().trim().min(1).max(30000) });
export const confirmProfileInput = z.object({ entries: z.array(profileEntrySchema).max(100) });
export const importJobInput = z.object({
  title: z.string().trim().min(1).max(200),
  company: z.string().max(200),
  text: z.string().trim().min(1).max(50000),
  url: z.string().url().optional(),
  location: z.string().optional(),
  salary: z.string().optional(),
});
export const messageInput = z.object({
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
  profile: schemas.profile,
  jobs: z.array(schemas.job),
  opportunities: z.array(schemas.opportunity),
  tasks: z.array(schemas.task),
  artifacts: z.array(schemas.artifact),
  applications: z.array(schemas.application),
  offers: z.array(schemas.offer),
  cards: z.array(schemas.card),
  responses: z.array(schemas.response),
  sessions: z.array(schemas.session),
  messages: z.array(schemas.message),
  workItems: z.array(schemas.workItem),
  runs: z.array(schemas.run),
  notifications: z.array(schemas.notification),
  policy: schemas.policy,
  triggers: z.array(schemas.triggerRule),
  sources: z.array(schemas.source),
  proposals: z.array(schemas.proposal),
  usage: z.array(schemas.usage),
  modelConfigured: z.boolean(),
  modelReady: z.boolean().optional(),
  modelError: z.string().optional(),
});
export type State = z.infer<typeof stateSchema>;
export const modelConfigurationInput = z.object({
  key: z.string().trim().min(1).max(4096),
  model: z.string().trim().min(1).max(200),
  baseUrl: z
    .string()
    .url()
    .max(1000)
    .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol)),
});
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
