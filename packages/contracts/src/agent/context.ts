import { z } from 'zod';
import { taskSchema, modelMessageSchema, type ModelMessage } from './runtime.js';
import { sessionSchema } from './session.js';
import { profileSchema, evidenceSchema } from '../career/index.js';
import { messageSchema } from '../system/messages.js';

export const contextInputSchema = z.object({
  task: taskSchema,
  profile: profileSchema,
  evidences: z.array(evidenceSchema),
  messages: z.array(messageSchema),
  session: sessionSchema,
});
export type ContextInput = z.infer<typeof contextInputSchema>;

export const contextOutputSchema = z.array(modelMessageSchema);
export type ContextOutput = z.infer<typeof contextOutputSchema>;

export interface Context {
  new (input: ContextInput): Context;
  getContext(): ModelMessage[];
  compactContext(): ModelMessage[];
}

export type context = Context;
