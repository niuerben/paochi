import { z } from 'zod';
import * as career from '../career/index.js';
import * as agent from '../agent/index.js';
import * as events from '../system/events.js';
import { messageSchema } from '../system/messages.js';
import { cardSchema, responseSchema } from '../infrastructure/automation/interaction.js';

export const schemas = {
  profile: career.profileSchema,
  evidence: career.evidenceSchema,
  job: career.jobSchema,
  opportunity: career.opportunitySchema,
  feedback: career.feedbackSchema,
  preparation: career.preparationSchema,
  artifact: career.artifactSchema,
  application: career.applicationSchema,
  offer: career.offerSchema,
  proposal: career.proposalSchema,
  session: agent.sessionSchema,
  message: messageSchema,
  task: agent.taskSchema,
  run: agent.runSchema,
  checkpoint: agent.checkpointSchema,
  toolExecution: agent.toolExecutionSchema,
  usage: agent.usageSchema,
  card: cardSchema,
  response: responseSchema,
  policy: events.policySchema,
  notification: events.notificationSchema,
  delivery: events.deliverySchema,
  triggerRule: events.triggerRuleSchema,
  triggerOccurrence: events.triggerOccurrenceSchema,
  source: events.sourceSchema,
  device: events.deviceSchema,
};

export type Kind = keyof typeof schemas;
export type Entities = { [K in Kind]: z.infer<(typeof schemas)[K]> };
export type Entity<K extends Kind> = Entities[K];

