import { z } from 'zod';
import { base, date, id, known } from '../foundations/common.js';
import { applicationUrlSchema } from './sources.js';

export const jobSchema = base.extend({
  matchScore: z.number().min(0).max(100).optional(),
  matchEvidence: z.object({
    role: z.number().min(0).max(40), skills: z.number().min(0).max(35),
    eligibility: z.number().min(0).max(20), preference: z.number().min(0).max(5),
    matched: z.array(z.string()), gaps: z.array(z.string()),
  }).optional(),
  title: z.string().trim().min(1).max(200),
  company: z.string().trim().min(1).max(200),
  platformJobId: z.string().trim().min(1).optional(),
  detailUrl: applicationUrlSchema.optional(),
  applyUrl: applicationUrlSchema.optional(),
  url: z.string().url().optional(),
  location: known(z.string()).optional(),
  salary: known(z.string()).optional(),
  locations: z.array(z.string().trim().min(1)).default([]),
  categories: z.array(z.string().trim().min(1)).default([]),
  responsibilities: z.string().trim().max(50000).optional(),
  requirements: z.string().trim().max(50000).optional(),
  status: z.enum(['OPEN', 'CLOSED']).default('OPEN'),
  text: z.string().min(1).max(50000),
  sourceId: z.string().default('manual'),
  sourceKey: z.string().default('manual'),
  contentHash: z.string().min(1),
  crawledAt: date.optional(),
  deadline: date.optional(),
});
export type Job = z.infer<typeof jobSchema>;

export const jobQuerySchema = z.object({
  id: id.optional(),
  keyword: z.string().trim().max(100).optional(),
  company: z.string().trim().max(100).optional(),
  location: z.string().trim().max(50).optional(),
  status: z.enum(['OPEN', 'CLOSED', 'ALL']).default('OPEN'),
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().nonnegative().default(0),
});
export type JobQuery = z.infer<typeof jobQuerySchema>;
