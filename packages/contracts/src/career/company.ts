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

export const companyDirectoryInputSchema = companyDirectorySchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  id: id.optional(),
  status: companyStatusSchema.optional().default('VERIFIED'),
});
export type CompanyDirectoryInput = z.input<typeof companyDirectoryInputSchema>;
