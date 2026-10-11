import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiResultSchema, command } from '../src/foundations/common.js';
import {
  bootstrapInput,
  pairInput,
  deviceConnectionOutput,
  pairCodeOutput,
  deliveryAcknowledgeInput,
} from '../src/system/api.js';
import { evidenceSchema } from '../src/career/index.js';
import { deliverySchema } from '../src/system/events.js';
import { toolSpecs } from '../src/agent/tools.js';
import {
  apiPolicy,
  pairingPolicy,
  evidencePolicy,
  evidenceUsePolicy,
  recoveryPolicy,
  deliveryPolicy,
  runtimePolicy,
  contractErrors,
} from '../src/foundations/policies.js';

describe('public API contracts', () => {
  const requestId = crypto.randomUUID();
  const envelope = apiResultSchema(z.object({ count: z.number().int() }));
  it('validates each envelope branch and its required payload', () => {
    expect(envelope.safeParse({ ok: true, data: { count: 0 }, requestId }).success).toBe(true);
    expect(envelope.safeParse({ ok: true, data: { count: '0' }, requestId }).success).toBe(false);
    expect(envelope.safeParse({ ok: false, data: { error: 'too large' }, requestId }).success).toBe(
      false,
    );
    expect(
      envelope.safeParse({ ok: false, error: { code: 'X', message: 'X' }, requestId }).success,
    ).toBe(false);
    expect(
      envelope.safeParse({ ok: true, data: { count: 1 }, requestId: 'not-uuid' }).success,
    ).toBe(false);
    expect(
      envelope.parse({
        ok: false,
        error: {
          code: 'VERSION_CONFLICT',
          message: 'changed',
          retryable: false,
          currentVersion: 2,
        },
        requestId,
      }).ok,
    ).toBe(false);
  });
  it('declares an actual-byte limit and an unambiguous failure response', () => {
    expect(apiPolicy.maxBodyBytes).toBe(1_000_000);
    expect(apiPolicy.bodySizeBasis).toBe('ACTUAL_BYTES');
    expect(apiPolicy.oversizedResponse).toEqual({
      status: 413,
      code: 'REQUEST_TOO_LARGE',
      retryable: false,
    });
    expect(
      envelope.safeParse({
        ok: false,
        error: { code: apiPolicy.oversizedResponse.code, message: 'too large', retryable: false },
        requestId,
      }).success,
    ).toBe(true);
  });
  it('keeps scan commands in the existing command shape and declares full identity', () => {
    expect(command.parse({ operationId: requestId, input: {} })).toEqual({
      operationId: requestId,
      input: {},
    });
    expect(command.safeParse({ input: {} }).success).toBe(false);
    expect(apiPolicy.commandIdentity).toEqual(['action', 'target', 'expectedVersion', 'input']);
    expect(apiPolicy.commandReceipt).toBe('COMMITTED_SUCCESS_ONLY');
    expect(apiPolicy.concurrentCommand).toBe('EXECUTE_ONCE');
  });
});

describe('device pairing contracts', () => {
  it('preserves the connection wire shapes and defaults', () => {
    expect(bootstrapInput.parse({})).toEqual({ kind: 'WEB' });
    expect(pairInput.parse({ code: '123456', name: 'phone' })).toEqual({
      code: '123456',
      name: 'phone',
      kind: 'WEB',
    });
    expect(pairInput.safeParse({ code: 123456, name: 'phone' }).success).toBe(false);
    expect(pairInput.safeParse({ code: 'bad', name: 'a'.repeat(101) }).success).toBe(false);
    expect(bootstrapInput.safeParse({ kind: 'ADMIN' }).success).toBe(false);
    // Bad code strings remain parseable so the service can return PAIR_EXPIRED.
    expect(pairInput.safeParse({ code: 'bad', name: 'phone' }).success).toBe(true);
    expect(
      deviceConnectionOutput.safeParse({ token: 'secret', deviceId: crypto.randomUUID() }).success,
    ).toBe(true);
    expect(deviceConnectionOutput.safeParse({ token: '', deviceId: 'bad' }).success).toBe(false);
  });
  it('requires a six-digit issued code and a UTC expiration', () => {
    expect(
      pairCodeOutput.safeParse({ code: '123456', expiresAt: '2026-10-06T12:00:00Z' }).success,
    ).toBe(true);
    expect(
      pairCodeOutput.safeParse({ code: '12345', expiresAt: '2026-10-06T12:00:00Z' }).success,
    ).toBe(false);
    expect(pairCodeOutput.safeParse({ code: '123456', expiresAt: 'tomorrow' }).success).toBe(false);
    expect(pairingPolicy.validityMs).toBe(300_000);
    expect(pairingPolicy.maxAttempts).toBe(10);
    expect(pairingPolicy.counterKey).toEqual(['codeGeneration', 'remoteAddress']);
    expect(pairingPolicy.rotate).toBe('INVALIDATE_OLD_CODE_AND_START_NEW_COUNTERS');
    expect(pairingPolicy.expiredCounters).toBe('DISCARD');
  });
});

describe('evidence and confirmation contracts', () => {
  it.each([
    ['ASSESSMENT', 'USER', true],
    ['ASSESSMENT', 'PROFILE_TEXT', true],
    ['ASSESSMENT', 'FEEDBACK', true],
    ['ASSESSMENT', 'MODEL', false],
    ['DRAFT_FACT', 'USER', true],
    ['DRAFT_FACT', 'PROFILE_TEXT', true],
    ['DRAFT_FACT', 'FEEDBACK', false],
    ['DRAFT_FACT', 'MODEL', false],
    ['PROFILE_PROPOSAL', 'USER', true],
    ['PROFILE_PROPOSAL', 'PROFILE_TEXT', true],
    ['PROFILE_PROPOSAL', 'FEEDBACK', true],
    ['PROFILE_PROPOSAL', 'MODEL', false],
  ] as const)('%s source eligibility for %s is %s', (use, source, eligible) => {
    expect((evidenceUsePolicy[use].sources as readonly string[]).includes(source)).toBe(eligible);
  });
  it('binds omitted subjects and feedback to server-resolved work context', () => {
    expect(toolSpecs.list_evidence.input.parse({})).toEqual({ limit: 10 });
    expect(toolSpecs.get_profile.input.parse({})).toEqual({});
    expect(evidencePolicy.omittedSubject).toBe('CURRENT_WORK_CONTEXT');
    expect(evidencePolicy.explicitSubject).toBe('CURRENT_WORK_RELATED_OBJECTS_ONLY');
    expect(evidencePolicy.feedbackBinding).toBe('RESOLVE_FEEDBACK_SUBJECT');
    expect(evidencePolicy.scopes.SUBJECT).toBe('BOUND_SUBJECT_ONLY');
    expect(evidenceUsePolicy.DRAFT_FACT.requiresConfirmedFactForUser).toBe(true);
    expect(evidencePolicy.validationStages).toEqual(['PROPOSE', 'CONFIRM']);
    expect(evidencePolicy.scopeExpansion).toBe('EXPLICIT_PROFILE_PROPOSAL_CONFIRMATION');
  });
  it('does not require new binding fields on existing evidence rows', () => {
    const evidence = {
      id: crypto.randomUUID(),
      version: 1,
      createdAt: '2026-10-06T12:00:00Z',
      updatedAt: '2026-10-06T12:00:00Z',
      source: 'PROFILE_TEXT',
      text: 'user text',
      scope: 'LONG_TERM',
    };
    expect(evidenceSchema.parse(evidence).revoked).toBe(false);
    expect(
      evidenceSchema.safeParse({
        ...evidence,
        source: 'FEEDBACK',
        scope: 'SUBJECT',
        subjectId: crypto.randomUUID(),
      }).success,
    ).toBe(true);
  });
});

describe('waiting-input recovery contract', () => {
  it('checks blocking cards after pending tools and before MODEL or DONE completion', () => {
    expect(recoveryPolicy.order).toEqual([
      'CHECK_CANCELLATION_AND_GENERATION',
      'REPLAY_PENDING_TOOLS',
      'CHECK_BLOCKING_CARDS',
      'MODEL_OR_FINISH',
    ]);
    expect(recoveryPolicy.checkBlockingAtPhases).toEqual(['MODEL', 'DONE']);
    expect(recoveryPolicy.unboundOpportunityCard).toBe('NON_BLOCKING');
    expect(recoveryPolicy.waitingCommit).toEqual([
      'checkpoint',
      'taskStatus',
      'runStatus',
      'releaseLease',
    ]);
  });
});

describe('delivery acknowledgment contracts', () => {
  it('requires a boolean receipt while preserving the existing delivery row', () => {
    expect(deliveryAcknowledgeInput.parse({ sent: false })).toEqual({ sent: false });
    expect(deliveryAcknowledgeInput.safeParse({}).success).toBe(false);
    expect(deliveryAcknowledgeInput.safeParse({ sent: 'false' }).success).toBe(false);
    expect(
      deliverySchema.safeParse({
        id: crypto.randomUUID(),
        version: 1,
        createdAt: '2026-10-06T12:00:00Z',
        updatedAt: '2026-10-06T12:00:00Z',
        notificationId: crypto.randomUUID(),
        deviceId: crypto.randomUUID(),
        channel: 'WINDOWS',
        status: 'CLAIMED',
        leaseUntil: '2026-10-06T12:00:30Z',
      }).success,
    ).toBe(true);
  });
  it.each([
    ['CLAIMED', 'SENT', true],
    ['CLAIMED', 'FAILED', true],
    ['CLAIMED', 'CLAIMED', false],
    ['SENT', 'FAILED', false],
    ['FAILED', 'SENT', false],
    ['SENT', 'SENT', false],
    ['FAILED', 'FAILED', false],
  ] as const)('%s -> %s permits a new state mutation: %s', (from, to, allowed) => {
    expect((deliveryPolicy.transitions[from] as readonly string[]).includes(to)).toBe(allowed);
  });
  it('defines terminal replay separately from mutations, before lease validation', () => {
    expect(deliveryPolicy.leaseMs).toBe(30_000);
    expect(deliveryPolicy.terminalReplay).toBe('RETURN_SAVED_RESULT_IF_SAME');
    expect(deliveryPolicy.terminalConflict).toBe('DELIVERY_STATE_CONFLICT');
    expect(deliveryPolicy.validationOrder).toEqual([
      'DEVICE',
      'TERMINAL_REPLAY_OR_CONFLICT',
      'LEASE',
      'CURRENT_NOTIFICATION',
      'COMMIT',
    ]);
    expect(deliveryPolicy.cancelledNotification).toBe('NEVER_RESTORE_DELIVERED');
    expect(contractErrors.DELIVERY_DEVICE_MISMATCH).toEqual({ status: 403, retryable: false });
    expect(contractErrors.DELIVERY_LEASE_EXPIRED).toEqual({ status: 409, retryable: false });
    expect(contractErrors.DELIVERY_STATE_CONFLICT).toEqual({ status: 409, retryable: false });
  });

  it('defines baseline runtime budget and lease policies', () => {
    expect(runtimePolicy.defaultLeaseMs).toBe(30_000);
    expect(runtimePolicy.maxRunDurationMs).toBe(90_000);
    expect(runtimePolicy.maxModelCalls).toBe(5);
    expect(runtimePolicy.maxToolCalls).toBe(8);
    expect(runtimePolicy.heartbeatIntervalMs).toBe(10_000);
  });
});



