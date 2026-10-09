import { z } from 'zod';
export const id = z.string().uuid();
export const date = z.iso.datetime();
export const base = z.object({
  id,
  version: z.number().int().positive(),
  createdAt: date,
  updatedAt: date,
});
export const workflow = z.enum(['scan-opportunities', 'prepare-and-apply']);
export const scope = z.enum(['SUBJECT', 'JOB_SEARCH', 'LONG_TERM']);
export const subject = z.object({
  kind: z.enum(['profile', 'job', 'opportunity', 'preparation', 'application', 'offer', 'conversation']),
  id: z.string(),
  version: z.number().int().nonnegative(),
});
export type Subject = z.infer<typeof subject>;
export const command = z.object({
  operationId: id,
  expectedVersion: z.number().int().positive().optional(),
  input: z.unknown(),
});
export type Command = z.infer<typeof command>;
export const errorSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  currentVersion: z.number().optional(),
});
export type ApiResult<T> =
  | { ok: true; data: T; requestId: string }
  | { ok: false; error: z.infer<typeof errorSchema>; requestId: string };
/** Public JSON envelope. HTTP status consistency must be enforced by the HTTP adapter. */
export const apiResultSchema = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data, requestId: id }),
    z.object({ ok: z.literal(false), error: errorSchema, requestId: id }),
  ]);
export const known = <T extends z.ZodType>(schema: T) =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('known'), value: schema }),
    z.object({ status: z.literal('unknown') }),
  ]);

