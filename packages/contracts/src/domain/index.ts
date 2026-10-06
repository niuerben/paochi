import { z } from 'zod';
import * as c from './career.js';
import * as r from './runtime.js';
import * as e from '../events/index.js';
import { cardSchema, responseSchema } from '../interaction/index.js';
export const schemas = {
  profile: c.profileSchema,
  evidence: c.evidenceSchema,
  job: c.jobSchema,
  opportunity: c.opportunitySchema,
  feedback: c.feedbackSchema,
  task: c.taskSchema,
  artifact: c.artifactSchema,
  application: c.applicationSchema,
  offer: c.offerSchema,
  proposal: c.proposalSchema,
  session: r.sessionSchema,
  message: r.messageSchema,
  workItem: r.workItemSchema,
  run: r.runSchema,
  checkpoint: r.checkpointSchema,
  step: r.stepSchema,
  toolExecution: r.toolExecutionSchema,
  usage: r.usageSchema,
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
