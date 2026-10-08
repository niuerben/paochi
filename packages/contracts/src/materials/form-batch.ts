import { z } from 'zod';
import { base, id } from '../common/index.js';
import { formFieldDefinitionSchema } from './index.js';

export const formBatchSchema = base.extend({
  taskId: id, taskVersion: z.number().int().positive(),
  artifactId: id, artifactVersion: z.number().int().positive(),
  formSnapshotId: id, browserSessionId: id,
  phase: z.enum(['DEFINE', 'ANSWERS']),
  fieldIds: z.array(id), cursor: z.number().int().nonnegative(),
  size: z.number().int().min(1).max(8), activeIds: z.array(id),
  definitions: z.array(formFieldDefinitionSchema),
  retries: z.number().int().min(0).max(2), maxOutputTokens: z.union([z.literal(8192), z.literal(16384)]),
  receipts: z.array(z.object({ cursor: z.number().int(), digest: z.string(), result: z.record(z.string(), z.unknown()) })),
  status: z.enum(['OPEN', 'FINISHED', 'FAILED']),
});
export type FormBatch = z.infer<typeof formBatchSchema>;
export const formBatchReceiptSchema = z.object({
  batchId: id, phase: z.enum(['DEFINE', 'ANSWERS']), status: z.enum(['OPEN', 'FINISHED', 'FAILED']),
  artifactVersion: z.number().int().positive(), cursor: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(), total: z.number().int().nonnegative(),
  next: z.boolean(),
});
