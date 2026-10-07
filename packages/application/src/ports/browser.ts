import type { z } from 'zod';
import type { browserApplicationBindingSchema } from '../../../contracts/src/application-form/index.js';
import type { resumeExportOutput } from '../../../contracts/src/materials/index.js';
import type { numericConstraintsSchema } from '../../../contracts/src/materials/index.js';

export type BrowserBinding = z.infer<typeof browserApplicationBindingSchema>;
export type BrowserFile = z.infer<typeof resumeExportOutput>;
export type ObservedFile = { name: string; mimeType: string; byteLength: number; sha256: string };
/** Raw website observations; semantic categories and material evidence belong to application. */
export interface ObservedControl {
  id: string;
  fieldRef: string;
  label: string;
  required: boolean;
  type: 'TEXT' | 'URL' | 'CHOICE' | 'FILE' | 'UNSUPPORTED';
  controlType: string;
  value: string;
  choices: string[];
  choiceValues: string[];
  choiceDisabled: boolean[];
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  numeric?: z.infer<typeof numericConstraintsSchema>;
  accept: string[];
  maxBytes?: number;
  files: ObservedFile[];
  validationMessage: string;
  disabled: boolean;
  readOnly: boolean;
}
export interface BrowserObservation {
  id: string;
  observationId: string;
  binding: BrowserBinding;
  observedAt: string;
  controls: ObservedControl[];
  access: 'AVAILABLE' | 'LOGIN_REQUIRED' | 'CAPTCHA_REQUIRED' | 'USER_TAKEOVER_REQUIRED';
  issues: string[];
}
export interface BrowserOpenRequest {
  taskId: string;
  jobId: string;
  pageUrl: string;
  /** Exact hostnames, including explicitly allowed login/frame hosts; no wildcards. */
  allowedHosts: string[];
}
export interface BrowserWriteContext {
  binding: BrowserBinding;
  formSnapshotId: string;
}
export type BrowserItemResult =
  | { fieldRef: string; status: 'FILLED'; readback: string }
  | { fieldRef: string; status: 'UPLOADED'; file: BrowserFile; observedFile: ObservedFile }
  | { fieldRef: string; status: 'FAILED' | 'NEEDS_USER'; code: string; message: string };
export interface BrowserWriteResult {
  observation: BrowserObservation;
  observationState: 'CURRENT' | 'LAST_KNOWN';
  results: BrowserItemResult[];
}
/** Only a trusted, authenticated file capability may supply bytes for the given source version. */
export type BrowserFileResolver = (
  file: BrowserFile,
  signal: AbortSignal,
) => Promise<{ file: BrowserFile; bytes: Uint8Array }>;
export interface BrowserPort {
  verificationChallenge?(binding: BrowserBinding, signal: AbortSignal): Promise<{ id: string } | undefined>;
  continueVerification?(input: { binding: BrowserBinding; challengeId: string; code: string;
    expected: BrowserObservation }, signal: AbortSignal, beforeClick: () => void): Promise<void>;
  open(input: BrowserOpenRequest, signal: AbortSignal): Promise<BrowserObservation>;
  observe(binding: BrowserBinding, signal: AbortSignal): Promise<BrowserObservation>;
  fill(
    input: BrowserWriteContext & {
      fields: Array<{ fieldRef: string; expectedValue: string; answer: string }>;
    },
    signal: AbortSignal,
  ): Promise<BrowserWriteResult>;
  upload(
    input: BrowserWriteContext & {
      attachments: Array<{ fieldRef: string; expectedFiles: ObservedFile[]; file: BrowserFile }>;
    },
    signal: AbortSignal,
  ): Promise<BrowserWriteResult>;
  closeSession(browserSessionId: string, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
  prepareSubmission?(input: BrowserWriteContext, signal: AbortSignal): Promise<string>;
  submitPrepared?(token: string, signal: AbortSignal, beforeClick: () => void): Promise<void>;
  submissionEvidence?(binding: BrowserBinding, signal: AbortSignal): Promise<import('./application-v2.js').SubmissionResult['evidence']>;
}
