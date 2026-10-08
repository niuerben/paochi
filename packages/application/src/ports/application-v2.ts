import type { z } from 'zod';
import type {
  StructuredArtifact,
  formFieldsProposalSchema,
  resumeExportOutput,
} from '../../../contracts/src/materials/index.js';
import type {
  observedApplicationReviewSchema,
  submissionAuthorizationSchema,
  applicationSubmissionResultSchema,
} from '../../../contracts/src/application-form/index.js';
import type { submissionReviewCardSchema } from '../../../contracts/src/interaction/application-form.js';
import type { BrowserObservation, BrowserBinding } from './browser.js';
import type { applicationRevalidationReceiptSchema } from '../../../contracts/src/application-form/revalidation.js';
import type { verificationRecordSchema, manualSubmissionSchema } from '../../../contracts/src/application-form/verification.js';

export type Review = z.infer<typeof observedApplicationReviewSchema>;
export type Authorization = z.infer<typeof submissionAuthorizationSchema>;
export type SubmissionResult = z.infer<typeof applicationSubmissionResultSchema>;
export type SubmissionCard = z.infer<typeof submissionReviewCardSchema>;
export type ResumeFile = z.infer<typeof resumeExportOutput>;
export type RevalidationReceipt = z.infer<typeof applicationRevalidationReceiptSchema>;
export type Attempt = {
  operationId: string;
  authorizationId: string;
  reviewId: string;
  binding: BrowserBinding;
  inputDigest: string;
  startedAt: string;
  executor: string;
  result?: SubmissionResult;
};
export interface ApplicationRecords {
  formBatch: import('../../../contracts/src/materials/form-batch.js').FormBatch;
  verification: z.infer<typeof verificationRecordSchema>;
  manualSubmission: z.infer<typeof manualSubmissionSchema>;
  material: StructuredArtifact;
  proposal: z.infer<typeof formFieldsProposalSchema>;
  observation: BrowserObservation;
  review: Review;
  authorization: Authorization;
  card: SubmissionCard;
  revalidation: RevalidationReceipt;
  reviewBasis: { id: string; evidenceDigest: string; jobVersion: number };
  write: {
    id: string;
    binding: BrowserBinding;
    fieldRef: string;
    value?: string;
    files?: import('./browser.js').ObservedFile[];
  };
}
export interface ApplicationRepository {
  get<K extends keyof ApplicationRecords>(kind: K, id: string): ApplicationRecords[K] | undefined;
  list<K extends keyof ApplicationRecords>(kind: K): ApplicationRecords[K][];
  save<K extends keyof ApplicationRecords>(kind: K, value: ApplicationRecords[K]): void;
  transaction<T>(fn: () => T): T;
  attempt(operationId: string): Attempt | undefined;
  consumed(authorizationId: string): Attempt | undefined;
  attempts(): Attempt[];
  claim(attempt: Attempt): boolean;
  finish(operationId: string, result: SubmissionResult): void;
  saveFile(file: ResumeFile, bytes: Uint8Array): void;
  file(fileId: string): { file: ResumeFile; bytes: Uint8Array; sha256: string } | undefined;
  files(): ResumeFile[];
}
export interface ResumeRenderer {
  render(text: string, signal: AbortSignal): Promise<Uint8Array>;
  close(): Promise<void>;
}
