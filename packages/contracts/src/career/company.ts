import { z } from 'zod';
import { id, date } from '../foundations/common.js';

export const companyStatusSchema = z.enum(['VERIFIED', 'CANDIDATE', 'EXPIRED']);
export type CompanyStatus = z.infer<typeof companyStatusSchema>;

export const companyDirectorySchema = z.object({
  id: id,
  name: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  internshipUrl: z.string().url().optional(),
  campusUrl: z.string().url().optional(),
  atsUrl: z.string().url().optional(),
  socialUrl: z.string().url().optional(),
  status: companyStatusSchema.default('VERIFIED'),
  lastSearchedAt: date.optional(),
  createdAt: date.optional(),
  updatedAt: date.optional(),
});
export type CompanyDirectory = z.infer<typeof companyDirectorySchema>;

// 只共享公开岗位证据。历史学历用于召回，不是当前岗位的硬门槛。
export const companyRoleEvidenceSchema = z.object({
  company: z.string().min(1), role: z.string().min(1), source: z.string().url(),
  degree: z.string().optional(), kind: z.enum(['实习', '校招', '社招', '未注明']),
  title: z.string().min(1), observedAt: z.number().nonnegative(),
});
export type CompanyRoleEvidence = z.infer<typeof companyRoleEvidenceSchema>;

export const cruiseStateSchema = z.object({
  company: z.string().min(1), role: z.string().min(1),
  firstAt: z.number(), checkedAt: z.number(), dueAt: z.number(),
  lastYieldAt: z.number().optional(), failure: z.boolean().optional(),
  plan: z.array(z.string()).optional(), used: z.number().int().nonnegative().optional(),
});
export type CruiseState = z.infer<typeof cruiseStateSchema>;

export const companyDirectoryInputSchema = companyDirectorySchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  id: id.optional(),
  status: companyStatusSchema.optional().default('VERIFIED'),
});
export type CompanyDirectoryInput = z.input<typeof companyDirectoryInputSchema>;
