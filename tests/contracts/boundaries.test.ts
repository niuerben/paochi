import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cardSchema,
  intentSchema,
  interactionSubmissionSchema,
  newCardSchema,
} from '../../packages/contracts/src/interaction/index.js';
import {
  apiOutputs,
  interactionOutputs,
  apiResponseSchema,
  publicDeviceSchema,
  syncEventOutput,
} from '../../packages/contracts/src/api/outputs.js';
import { toolFailureSchema, toolResultSchema } from '../../packages/contracts/src/tools/index.js';
import {
  relatedSubjectPaths,
  toolFailureAction,
} from '../../packages/contracts/src/policies/boundaries.js';
import {
  applicationUrlSchema,
  jobSubmissionInput,
  sourceJobOutput,
  sourceReadOutput,
} from '../../packages/contracts/src/sources/index.js';
import { jobSchema } from '../../packages/contracts/src/domain/career.js';

const at = '2026-10-06T12:00:00Z';
const metadata = () => ({ id: crypto.randomUUID(), version: 1, createdAt: at, updatedAt: at });
const card = () =>
  cardSchema.parse({
    ...metadata(),
    sessionId: crypto.randomUUID(),
    subject: { kind: 'task', id: crypto.randomUUID(), version: 1 },
    kind: 'review',
    title: 'Review',
    explanation: '',
    acceptsText: true,
    status: 'OPEN',
    payload: {},
    options: [
      { id: 'confirm', label: 'Confirm', intent: 'confirm_material', requiresConfirmation: true },
    ],
  });
const device = () => ({
  ...metadata(),
  name: 'test',
  kind: 'WEB',
  tokenHash: 'private',
  revoked: false,
  lastSeenAt: at,
});

describe('interaction boundaries', () => {
  it('accepts option with supplementary text without changing its intent', () => {
    const parsed = interactionSubmissionSchema.parse({
      card: card(),
      input: { optionId: 'confirm', text: 'checked', confirmed: true },
      submittedAt: at,
    });
    expect(parsed.input.optionId).toBe('confirm');
    expect(parsed.input.text).toBe('checked');
    expect(parsed.card.options[0]?.intent).toBe('confirm_material');
  });
  it('requires confirmation even if accompanying text says yes', () => {
    const parsed = interactionSubmissionSchema.safeParse({
      card: card(),
      input: { optionId: 'confirm', text: 'yes' },
      submittedAt: at,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.message).toBe('CONFIRMATION_REQUIRED');
  });
  it('accepts pure text as text input rather than synthesizing a selected option', () => {
    const parsed = interactionSubmissionSchema.parse({
      card: card(),
      input: { text: 'accept', confirmed: true },
      submittedAt: at,
    });
    expect(parsed.input.optionId).toBeUndefined();
  });
  it.each([
    [{ text: 'note' }, false],
    [{ optionId: 'confirm', text: 'note', confirmed: true }, false],
    [{ optionId: 'confirm', text: '   ', confirmed: true }, true],
  ])('enforces disabled text with %j', (input, expected) => {
    expect(
      interactionSubmissionSchema.safeParse({
        card: { ...card(), acceptsText: false },
        input,
        submittedAt: at,
      }).success,
    ).toBe(expected);
  });
  it.each([
    ['2026-10-06T11:59:59Z', true],
    ['2026-10-06T12:00:00Z', false],
    ['2026-10-06T12:00:01Z', false],
  ])('checks expiration at %s', (submittedAt, expected) => {
    expect(
      interactionSubmissionSchema.safeParse({
        card: { ...card(), expiresAt: at },
        input: { text: 'reply' },
        submittedAt,
      }).success,
    ).toBe(expected);
  });
  it('rejects a closed card or an unknown option', () => {
    expect(
      interactionSubmissionSchema.safeParse({
        card: { ...card(), status: 'ANSWERED' },
        input: { text: 'reply' },
        submittedAt: at,
      }).success,
    ).toBe(false);
    expect(
      interactionSubmissionSchema.safeParse({
        card: card(),
        input: { optionId: 'unknown' },
        submittedAt: at,
      }).success,
    ).toBe(false);
  });
  it('rejects duplicate IDs, unsafe confirmation flags and invalid intent-subject combinations on new cards', () => {
    const current = card();
    expect(newCardSchema.safeParse(current).success).toBe(true);
    expect(
      newCardSchema.safeParse({ ...current, options: [...current.options, ...current.options] })
        .success,
    ).toBe(false);
    expect(
      newCardSchema.safeParse({
        ...current,
        options: [{ ...current.options[0], requiresConfirmation: false }],
      }).success,
    ).toBe(false);
    expect(
      newCardSchema.safeParse({ ...current, subject: { ...current.subject, kind: 'job' } }).success,
    ).toBe(false);
    expect(
      newCardSchema.safeParse({ ...current, options: [{ ...current.options[0], id: ' ' }] })
        .success,
    ).toBe(false);
    // Compatibility: stricter new-card rules do not make old rows unreadable.
    expect(
      cardSchema.safeParse({ ...current, options: [...current.options, ...current.options] })
        .success,
    ).toBe(true);
  });
});

describe('concrete API output contracts', () => {
  it('covers each interaction intent and rejects a different intent result', () => {
    expect(
      Object.keys(interactionOutputs)
        .filter((key) => key !== 'TEXT_ONLY')
        .sort(),
    ).toEqual([...intentSchema.options].sort());
    expect(interactionOutputs.dismiss.safeParse({ dismissed: true }).success).toBe(true);
    expect(interactionOutputs.confirm_material.safeParse({ dismissed: true }).success).toBe(false);
  });
  it('covers every JSON route exposed by the HTTP app, including generated list/detail routes', () => {
    const app = readFileSync('apps/server/src/http/app.ts', 'utf8');
    const routes = [...app.matchAll(/app\.(get|post)\('\/api\/v1\/([^']+)'/g)].map(
      (match) => `${match[1]!.toUpperCase()} ${match[2]}`,
    );
    const commands = app.split('const routes:')[1]!.split('for (const [path, action]')[0]!;
    routes.push(
      ...[...commands.matchAll(/\['([^']+)', '[^']+'\]/g)].map((match) => `POST ${match[1]}`),
    );
    const lists = app.split('const lists = {')[1]!.split('} as const')[0]!;
    for (const match of lists.matchAll(/(?:'([^']+)'|([\w-]+)):\s*'[^']+'/g)) {
      const name = match[1] ?? match[2];
      routes.push(`GET ${name}`, `GET ${name}/:id`);
    }
    const jsonRoutes = routes.filter((route) => route !== 'GET runs/:id/events');
    expect([...new Set(jsonRoutes)].sort()).toEqual(Object.keys(apiOutputs).sort());
  });
  it('rejects wrong successful data while accepting the same endpoint failure envelope', () => {
    const schema = apiResponseSchema('POST tasks/:id/open');
    expect(
      schema.safeParse({
        ok: true,
        requestId: crypto.randomUUID(),
        data: { url: 'https://example.com' },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ok: false,
        requestId: crypto.randomUUID(),
        error: { code: 'LINK_REQUIRED', message: 'missing', retryable: false },
      }).success,
    ).toBe(true);
  });
  it('removes device secrets from the public DTO and sync event data', () => {
    const raw = device();
    expect(publicDeviceSchema.parse(raw)).not.toHaveProperty('tokenHash');
    const event = syncEventOutput.parse({
      cursor: 1,
      type: 'device.changed',
      entityKind: 'device',
      entityId: raw.id,
      at,
      data: raw,
    });
    expect(event.data).not.toHaveProperty('tokenHash');
    expect(syncEventOutput.safeParse({ ...event, entityKind: 'job', data: raw }).success).toBe(
      false,
    );
  });
  it('rejects source errors in successful scan output', () => {
    const source = { ...metadata(), board: 'test', jobCount: 0 };
    expect(apiOutputs['POST triggers/scan'].safeParse(source).success).toBe(true);
    expect(
      apiOutputs['POST triggers/scan'].safeParse({ ...source, error: 'network' }).success,
    ).toBe(false);
  });
});

describe('tool failure contracts', () => {
  it('accepts a raw successful DTO or a typed failure, without adding the HTTP envelope', () => {
    const schema = toolResultSchema('save_draft');
    expect(schema.safeParse({ id: crypto.randomUUID(), version: 1 }).success).toBe(true);
    expect(
      schema.safeParse({ ok: false, error: { code: 'INVALID_INPUT', message: 'bad args' } })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ ok: true, data: { id: crypto.randomUUID(), version: 1 } }).success,
    ).toBe(false);
    expect(
      toolFailureSchema.safeParse({ ok: false, error: { code: '', message: 'bad args' } }).success,
    ).toBe(false);
    expect(toolFailureSchema.safeParse({ ok: false, error: { code: 'X' } }).success).toBe(false);
  });
  it.each([
    ['VERSION_CONFLICT', 'MODEL_CORRECT'],
    ['EVIDENCE_REVOKED', 'MODEL_CORRECT'],
    ['TOOL_TIMEOUT', 'MODEL_CORRECT'],
    ['TOOL_NOT_ALLOWED', 'FAIL_RUN'],
    ['TOOL_CONFLICT', 'FAIL_RUN'],
    ['TOOL_BUDGET', 'FAIL_RUN'],
    ['LEASE_REVOKED', 'STOP_REVOKED'],
    ['RUN_CANCELLED', 'STOP_CANCELLED'],
    ['SERVER_STOPPING', 'RECOVER_SHUTDOWN'],
    ['unknown-error', 'FAIL_RUN'],
    ['toString', 'FAIL_RUN'],
  ])('maps %s to %s', (code, expected) => expect(toolFailureAction(code)).toBe(expected));
  it('does not authorize sibling offers or unrelated tasks through a common job', () => {
    expect(relatedSubjectPaths.offer).toContain('applicationId.taskId');
    expect(relatedSubjectPaths.offer.some((path) => path.includes('offer['))).toBe(false);
    expect(relatedSubjectPaths.job.some((path) => path.includes('task['))).toBe(false);
    expect(relatedSubjectPaths.conversation).toEqual(['self', 'profile']);
  });
});

describe('application links and JD ingestion', () => {
  it.each([
    ['https://example.com/apply?a=1&b=2#form', true],
    ['https://user:pass@example.com/apply', false],
    ['http://example.com/apply', false],
    ['javascript:alert(1)', false],
    ['file:///C:/private', false],
    ['/apply', false],
    ['//example.com/apply', false],
  ])('validates link %s', (url, expected) =>
    expect(applicationUrlSchema.safeParse(url).success).toBe(expected),
  );
  it('trims only URL boundaries and leaves query parameters and fragments intact', () => {
    expect(applicationUrlSchema.parse(' https://example.com/apply?b=2&a=1#form ')).toBe(
      'https://example.com/apply?b=2&a=1#form',
    );
  });
  it('normalizes fields while preserving internal manual JD formatting', () => {
    const parsed = jobSubmissionInput.parse({
      title: ' Engineer ',
      company: ' Acme ',
      text: ' First\n  second ',
      location: '   ',
      salary: '',
    });
    expect(parsed.title).toBe('Engineer');
    expect(parsed.text).toBe('First\n  second');
    expect(parsed.location).toBeUndefined();
    expect(parsed.salary).toBeUndefined();
  });
  it('rejects empty source bodies instead of substituting the title', () => {
    const job = { title: 'Engineer', company: 'test', text: ' ', sourceKey: '123' };
    expect(sourceJobOutput.safeParse(job).success).toBe(false);
    expect(
      sourceReadOutput.safeParse({ text: '', url: 'https://example.com/apply', fetchedAt: at })
        .success,
    ).toBe(false);
  });
  it('accepts the exact body limit and rejects overlong content without truncation', () => {
    const job = { title: 'Engineer', company: 'test', text: 'x'.repeat(50000), sourceKey: '123' };
    expect(sourceJobOutput.parse(job).text).toHaveLength(50000);
    expect(sourceJobOutput.safeParse({ ...job, text: `${job.text}x` }).success).toBe(false);
  });
  it('keeps historical non-HTTPS job rows readable without authorizing new ingestion', () => {
    const job = {
      ...metadata(),
      title: 'Engineer',
      company: 'test',
      text: 'body',
      url: 'http://example.com/apply',
      location: { status: 'unknown' },
      salary: { status: 'unknown' },
      sourceId: 'manual',
      sourceKey: 'old',
      contentHash: 'old',
    };
    expect(jobSchema.safeParse(job).success).toBe(true);
    expect(jobSubmissionInput.safeParse(job).success).toBe(false);
  });
});
