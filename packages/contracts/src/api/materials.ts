import { z } from 'zod';
import { schemas } from '../domain/index.js';
import {
  formAnswerTextSchema,
  formQuestionsInput,
  materialTargetSchema,
  structuredArtifactSchema,
  resumeExportInput,
  resumeExportOutput,
  formFieldCopyOutput,
} from '../materials/index.js';

/** Proposed routes, not part of apiOutputs until implemented and activated. */
export const materialApiContracts = {
  'POST tasks/:id/form-questions': { input: formQuestionsInput, output: schemas.workItem },
  'POST material-field-proposals/:id/respond': {
    input: z.object({ confirmed: z.boolean() }),
    output: z.union([structuredArtifactSchema, z.object({ rejected: z.literal(true) })]),
  },
  'POST artifacts/:id/form-fields/:fieldId/edit': {
    input: z.object({ fieldVersion: z.number().int().positive(), answer: formAnswerTextSchema }),
    output: structuredArtifactSchema,
  },
  'POST artifacts/:id/resume/edit': {
    input: z.object({
      resumeVersion: z.number().int().positive(),
      resumeText: z.string().max(30000),
    }),
    output: structuredArtifactSchema,
  },
  'POST artifacts/:id/confirm': {
    input: z.object({ target: materialTargetSchema, confirmed: z.literal(true) }),
    output: structuredArtifactSchema,
  },
  'POST artifacts/:id/resume/export': { input: resumeExportInput, output: resumeExportOutput },
  'GET artifacts/:id/form-fields/:fieldId/copy': { output: formFieldCopyOutput },
} as const;
