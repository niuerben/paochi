import { describe, expect, it } from 'vitest';
import {
  formFieldSchema,
  structuredArtifactSchema,
  readyMaterialSchema,
  materialMissing,
  formFieldsProposalSchema,
  materialClarificationBindingSchema,
  resumeExportOutput,
  formMaterialPolicy,
} from '../../packages/contracts/src/materials/index.js';
import { materialToolSpecs } from '../../packages/contracts/src/tools/materials.js';
import { materialApiContracts } from '../../packages/contracts/src/api/materials.js';
import { toolSpecs } from '../../packages/contracts/src/tools/index.js';
import { apiOutputs } from '../../packages/contracts/src/api/outputs.js';
import { artifactSchema } from '../../packages/contracts/src/domain/career.js';

const metadata = () => ({
  id: crypto.randomUUID(),
  version: 1,
  createdAt: '2026-10-06T12:00:00Z',
  updatedAt: '2026-10-06T12:00:00Z',
});
const field = (required = true) =>
  formFieldSchema.parse({
    id: crypto.randomUUID(),
    version: 1,
    label: '期望薪资',
    required,
    category: 'PREFERENCE',
    type: 'TEXT',
    answer: '',
    evidenceIds: [],
    status: 'MISSING',
  });
const bundle = () =>
  structuredArtifactSchema.parse({
    ...metadata(),
    formatVersion: 2,
    taskId: crypto.randomUUID(),
    resumeText: '简历正文',
    resumeVersion: 1,
    resumeStatus: 'CONFIRMED',
    resumeEvidenceIds: [crypto.randomUUID()],
    resumeMissing: [],
    formFields: [field()],
  });

describe('structured form material contracts', () => {
  it('keeps a resume and multiple independently identified fields in one bundle', () => {
    const artifact = bundle();
    const parsed = structuredArtifactSchema.parse({
      ...artifact,
      formFields: [artifact.formFields[0], { ...field(), label: '到岗时间' }],
    });
    expect(parsed.resumeText).toBe('简历正文');
    expect(parsed.formFields).toHaveLength(2);
    expect(new Set(parsed.formFields.map((value) => value.id)).size).toBe(2);
    expect(
      structuredArtifactSchema.safeParse({
        ...artifact,
        formFields: [artifact.formFields[0], artifact.formFields[0]],
      }).success,
    ).toBe(false);
  });
  it('derives missing from state rather than accepting a caller-cleared missing array', () => {
    const artifact = structuredArtifactSchema.parse({ ...bundle(), missing: [] });
    expect(materialMissing(artifact)).toEqual([
      { target: 'FORM_FIELD', id: artifact.formFields[0]!.id, prompt: '期望薪资', blocking: true },
    ]);
    expect(readyMaterialSchema.safeParse(artifact).success).toBe(false);
  });
  it('resolves only a filled field and still requires explicit user review', () => {
    const original = bundle();
    const salary = original.formFields[0]!;
    const answered = structuredArtifactSchema.parse({
      ...original,
      formFields: [
        {
          ...salary,
          version: 2,
          answer: '30–35k',
          evidenceIds: [crypto.randomUUID()],
          responseIds: [crypto.randomUUID()],
          status: 'DRAFT',
        },
      ],
    });
    expect(materialMissing(answered)).toHaveLength(0);
    expect(readyMaterialSchema.safeParse(answered).success).toBe(false);
    expect(
      readyMaterialSchema.safeParse({
        ...answered,
        formFields: [{ ...answered.formFields[0], status: 'CONFIRMED' }],
      }).success,
    ).toBe(true);
  });
  it('does not unblock a required combined question after a partial answer', () => {
    const partial = formFieldSchema.parse({
      ...field(),
      label: '到岗时间及竞业情况',
      category: 'FACT',
      answer: '两周后到岗',
      evidenceIds: [crypto.randomUUID()],
      missingReasons: ['尚未提供竞业情况'],
      status: 'MISSING',
    });
    const artifact = structuredArtifactSchema.parse({ ...bundle(), formFields: [partial] });
    expect(materialMissing(artifact)[0]?.blocking).toBe(true);
    expect(readyMaterialSchema.safeParse(artifact).success).toBe(false);
    expect(formFieldSchema.safeParse({ ...partial, status: 'CONFIRMED' }).success).toBe(false);
  });
  it('allows an optional empty field but requires review of populated optional fields', () => {
    const artifact = structuredArtifactSchema.parse({ ...bundle(), formFields: [field(false)] });
    expect(materialMissing(artifact)[0]?.blocking).toBe(false);
    expect(readyMaterialSchema.safeParse(artifact).success).toBe(true);
    expect(
      readyMaterialSchema.safeParse({
        ...artifact,
        formFields: [
          {
            ...artifact.formFields[0],
            answer: 'optional',
            evidenceIds: [crypto.randomUUID()],
            status: 'DRAFT',
          },
        ],
      }).success,
    ).toBe(false);
  });
  it('rejects confirmed empty resumes and detects initial missing resume content', () => {
    expect(structuredArtifactSchema.safeParse({ ...bundle(), resumeText: '' }).success).toBe(false);
    const empty = structuredArtifactSchema.parse({
      ...bundle(),
      resumeText: '',
      resumeStatus: 'DRAFT',
      formFields: [],
    });
    expect(
      materialMissing(empty).some((value) => value.target === 'RESUME' && value.blocking),
    ).toBe(true);
    expect(readyMaterialSchema.safeParse(empty).success).toBe(false);
  });
  it('counts field length as Unicode code points without truncation', () => {
    const answer = {
      ...field(),
      answer: '😀😀',
      evidenceIds: [crypto.randomUUID()],
      status: 'DRAFT',
      maxLength: 2,
    };
    expect(formFieldSchema.parse(answer).answer).toBe('😀😀');
    expect(formFieldSchema.safeParse({ ...answer, answer: '😀😀😀' }).success).toBe(false);
  });
  it('requires actual choice labels and valid URL answers', () => {
    const ready = { ...field(), evidenceIds: [crypto.randomUUID()], status: 'DRAFT' };
    expect(
      formFieldSchema.safeParse({ ...ready, type: 'CHOICE', choices: ['是', '否'], answer: '是' })
        .success,
    ).toBe(true);
    expect(
      formFieldSchema.safeParse({
        ...ready,
        type: 'CHOICE',
        choices: ['是', '否'],
        answer: 'maybe',
      }).success,
    ).toBe(false);
    expect(
      formFieldSchema.safeParse({ ...ready, type: 'URL', answer: 'https://github.com/example' })
        .success,
    ).toBe(true);
    expect(
      formFieldSchema.safeParse({ ...ready, type: 'URL', answer: 'javascript:alert(1)' }).success,
    ).toBe(false);
  });
});

describe('answer update and confirmation boundaries', () => {
  const context = () => ({
    taskId: crypto.randomUUID(),
    taskVersion: 1,
    artifactId: crypto.randomUUID(),
    artifactVersion: 1,
  });
  it('requires field versions and evidence, rejecting duplicate field patches', () => {
    const answer = {
      fieldId: crypto.randomUUID(),
      fieldVersion: 1,
      answer: '30k',
      evidenceIds: [crypto.randomUUID()],
    };
    expect(
      materialToolSpecs.save_form_answers.input.safeParse({ ...context(), answers: [answer] })
        .success,
    ).toBe(true);
    expect(
      materialToolSpecs.save_form_answers.input.safeParse({
        ...context(),
        answers: [answer, answer],
      }).success,
    ).toBe(false);
    expect(
      materialToolSpecs.save_form_answers.input.safeParse({
        ...context(),
        answers: [{ ...answer, fieldVersion: undefined }],
      }).success,
    ).toBe(false);
    expect(
      materialToolSpecs.save_form_answers.input.safeParse({
        ...context(),
        answers: [{ ...answer, evidenceIds: [] }],
      }).success,
    ).toBe(false);
  });
  it('does not accept caller-selected confirmation status or resume overwrites in answer patches', () => {
    const parsed = materialToolSpecs.save_form_answers.input.parse({
      ...context(),
      resumeText: 'overwrite',
      answers: [
        {
          fieldId: crypto.randomUUID(),
          fieldVersion: 1,
          answer: '30k',
          evidenceIds: [crypto.randomUUID()],
          status: 'CONFIRMED',
        },
      ],
    });
    expect(parsed).not.toHaveProperty('resumeText');
    expect(parsed.answers[0]).not.toHaveProperty('status');
  });
  it('binds clarification to the exact artifact and field versions', () => {
    expect(
      materialClarificationBindingSchema.safeParse({
        artifactId: crypto.randomUUID(),
        artifactVersion: 1,
        fieldId: crypto.randomUUID(),
        fieldVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      materialClarificationBindingSchema.safeParse({ fieldId: crypto.randomUUID() }).success,
    ).toBe(false);
  });
  it('requires explicit confirmation and a valid section target', () => {
    const schema = materialApiContracts['POST artifacts/:id/confirm'].input;
    expect(
      schema.safeParse({
        target: { kind: 'FORM_FIELD', fieldId: crypto.randomUUID(), fieldVersion: 2 },
        confirmed: true,
      }).success,
    ).toBe(true);
    expect(schema.safeParse({ target: { kind: 'ALL' }, confirmed: false }).success).toBe(false);
    expect(schema.safeParse({ target: { kind: 'FORM_FIELD' }, confirmed: true }).success).toBe(
      false,
    );
  });
  it('rejects duplicate IDs in field definition proposals', () => {
    const current = context();
    const definition = field();
    expect(
      formFieldsProposalSchema.safeParse({
        ...metadata(),
        ...current,
        sourceMessageId: crypto.randomUUID(),
        fields: [definition, definition],
        status: 'OPEN',
      }).success,
    ).toBe(false);
  });
});

describe('file and activation boundaries', () => {
  it('requires compatible PDF metadata instead of accepting a text filename', () => {
    const exported = {
      fileId: crypto.randomUUID(),
      artifactId: crypto.randomUUID(),
      artifactVersion: 1,
      resumeVersion: 1,
      format: 'PDF',
      mimeType: 'application/pdf',
      fileName: 'resume.pdf',
      byteLength: 1000,
      status: 'DRAFT',
    };
    expect(resumeExportOutput.safeParse(exported).success).toBe(true);
    expect(resumeExportOutput.safeParse({ ...exported, fileName: 'resume.txt' }).success).toBe(
      false,
    );
    expect(resumeExportOutput.safeParse({ ...exported, mimeType: 'text/plain' }).success).toBe(
      false,
    );
    // Actual PDF bytes must be verified by the future exporter, not inferred from metadata.
  });
  it('keeps candidate tools and routes out of the currently exposed registries', () => {
    expect(Object.keys(toolSpecs)).not.toContain('save_form_answers');
    expect(Object.keys(apiOutputs)).not.toContain('POST artifacts/:id/confirm');
    expect(formMaterialPolicy.acquisition).toBe('USER_PASTED_QUESTIONS_THEN_USER_REVIEW');
    expect(formMaterialPolicy.resumeExport).toBe('RESUME_ONLY_NEVER_FORM_ANSWERS');
  });
  it('preserves the old artifact without silently treating mixed text as a v2 resume', () => {
    const old = {
      ...metadata(),
      taskId: crypto.randomUUID(),
      text: 'mixed text',
      evidenceIds: [],
      missing: ['salary'],
      status: 'DRAFT',
    };
    expect(artifactSchema.safeParse(old).success).toBe(true);
    expect(structuredArtifactSchema.safeParse(old).success).toBe(false);
  });
});
