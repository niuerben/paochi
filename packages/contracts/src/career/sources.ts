import { z } from 'zod';
import { date } from '../foundations/common.js';

/** A link may be opened, but this schema does not certify employer ownership. */
export const applicationUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, '申请链接必须为不含用户名和密码的 HTTPS URL');

/** New ingestion boundary; historical job rows retain their existing schema. */
export const jobSubmissionInput = z.object({
  title: z.string().trim().min(1).max(200),
  company: z.string().trim().max(200),
  text: z.string().trim().min(1).max(50000),
  url: applicationUrlSchema.optional(),
  location: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
  salary: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
});
export const sourceJobOutput = jobSubmissionInput.extend({ sourceKey: z.string().min(1) });
export const sourceReadOutput = z.object({
  text: z.string().trim().min(1).max(50000),
  url: applicationUrlSchema,
  fetchedAt: date,
});

export const linkPolicy = {
  openProtocol: 'https:',
  credentials: 'REJECT',
  platforms: ['WEB', 'WINDOWS'],
  employerOwnership: 'NOT_CERTIFIED_BY_URL_SYNTAX_OR_SOURCE_PROVENANCE',
  manualTrust: 'USER_SUPPLIED',
  sourceTrust: 'CONFIGURED_SOURCE_SUPPLIED',
  fetch: {
    origin: 'https://boards-api.greenhouse.io',
    pathPrefix: '/v1/boards/',
    boardPattern: '^[a-zA-Z0-9_-]+$',
    resourcePattern: '^\\d+$',
    redirect: 'REJECT',
    arbitraryApplicationUrl: 'NEVER_FETCH_AS_SOURCE',
  },
} as const;

export const jobIngestionPolicy = {
  emptySourceBody: 'REJECT_ITEM_NOT_TITLE_FALLBACK',
  sourceIdentity: ['sourceId', 'sourceKey'],
  manualIdentityWithUrl: 'MANUAL_AND_TRIMMED_URL_EXACT_STRING',
  manualIdentityWithoutUrl: 'NEW_UUID_PER_NEW_COMMAND',
  fingerprintFields: ['title', 'company', 'text', 'location', 'salary', 'url'],
  fingerprintEncoding: 'JSON_ARRAY_STRING_NOT_CRYPTOGRAPHIC_HASH',
  sourceHtml: 'GREENHOUSE_PLAIN_TEXT_V1',
  overlongBody: 'REJECT_NOT_TRUNCATE',
  unchangedContent: 'RETURN_EXISTING_WITHOUT_VERSION_OR_EVENT',
  changedContent: 'INCREMENT_VERSION_INVALIDATE_DEPENDENTS_AND_REASSESS',
} as const;


