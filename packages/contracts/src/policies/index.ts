/** Normative contracts for the next implementation stage; exporting does not enforce them. */
export const apiPolicy = {
  maxBodyBytes: 1_000_000,
  bodySizeBasis: 'ACTUAL_BYTES',
  commandIdentity: ['action', 'target', 'expectedVersion', 'input'],
  commandReceipt: 'COMMITTED_SUCCESS_ONLY',
  concurrentCommand: 'EXECUTE_ONCE',
  oversizedResponse: { status: 413, code: 'REQUEST_TOO_LARGE', retryable: false },
} as const;

export const pairingPolicy = {
  validityMs: 300_000,
  maxAttempts: 10,
  counterKey: ['codeGeneration', 'remoteAddress'],
  rotate: 'INVALIDATE_OLD_CODE_AND_START_NEW_COUNTERS',
  expiredCounters: 'DISCARD',
} as const;

/** Source eligibility is necessary, not sufficient: binding, scope and use must also match. */
export const evidenceUsePolicy = {
  ASSESSMENT: {
    sources: ['USER', 'PROFILE_TEXT', 'FEEDBACK'],
    requiresConfirmedFactForUser: false,
  },
  DRAFT_FACT: { sources: ['USER', 'PROFILE_TEXT'], requiresConfirmedFactForUser: true },
  PROFILE_PROPOSAL: {
    sources: ['USER', 'PROFILE_TEXT', 'FEEDBACK'],
    requiresConfirmedFactForUser: false,
  },
} as const;
export type EvidenceUse = keyof typeof evidenceUsePolicy;
export const evidencePolicy = {
  omittedSubject: 'CURRENT_WORK_CONTEXT',
  explicitSubject: 'CURRENT_WORK_RELATED_OBJECTS_ONLY',
  feedbackBinding: 'RESOLVE_FEEDBACK_SUBJECT',
  scopes: {
    SUBJECT: 'BOUND_SUBJECT_ONLY',
    JOB_SEARCH: 'CURRENT_JOB_SEARCH',
    LONG_TERM: 'LONG_TERM_PROFILE',
  },
  validationStages: ['PROPOSE', 'CONFIRM'],
  scopeExpansion: 'EXPLICIT_PROFILE_PROPOSAL_CONFIRMATION',
  missingFacts: 'LIST_IN_MISSING',
} as const;

export const recoveryPolicy = {
  blockingCard: 'CURRENT_WORK_ITEM_OPEN_VALID_CARD',
  unboundOpportunityCard: 'NON_BLOCKING',
  order: [
    'CHECK_CANCELLATION_AND_GENERATION',
    'REPLAY_PENDING_TOOLS',
    'CHECK_BLOCKING_CARDS',
    'MODEL_OR_FINISH',
  ],
  checkBlockingAtPhases: ['MODEL', 'DONE'],
  waitingCommit: ['checkpoint', 'workItemStatus', 'runStatus', 'releaseLease'],
} as const;

export const deliveryPolicy = {
  leaseMs: 30_000,
  transitions: { CLAIMED: ['SENT', 'FAILED'], SENT: [], FAILED: [] },
  terminalReplay: 'RETURN_SAVED_RESULT_IF_SAME',
  terminalConflict: 'DELIVERY_STATE_CONFLICT',
  cancelledNotification: 'NEVER_RESTORE_DELIVERED',
  validationOrder: [
    'DEVICE',
    'TERMINAL_REPLAY_OR_CONFLICT',
    'LEASE',
    'CURRENT_NOTIFICATION',
    'COMMIT',
  ],
} as const;

export const contractErrors = {
  CARD_EXPIRED: { status: 409, retryable: false },
  TEXT_NOT_ALLOWED: { status: 400, retryable: false },
  INVALID_OPTION: { status: 400, retryable: false },
  INVALID_CARD: { status: 400, retryable: false },
  CARD_CLOSED: { status: 409, retryable: false },
  CONFIRMATION_REQUIRED: { status: 409, retryable: false },
  RELATION_CONFLICT: { status: 409, retryable: false },
  LINK_PROTOCOL_NOT_ALLOWED: { status: 400, retryable: false },
  LINK_CREDENTIALS_NOT_ALLOWED: { status: 400, retryable: false },
  SOURCE_CONTENT_MISSING: { status: 422, retryable: false },
  SOURCE_CONTENT_TOO_LARGE: { status: 422, retryable: false },
  SOURCE_UNAVAILABLE: { status: 502, retryable: true },
  MATERIAL_FIELD_CONFLICT: { status: 409, retryable: false },
  MATERIAL_FIELD_NOT_FOUND: { status: 404, retryable: false },
  MATERIAL_MISSING_INPUT: { status: 409, retryable: false },
  MATERIAL_RESPONSE_MISMATCH: { status: 409, retryable: false },
  EXPORT_FORMAT_UNAVAILABLE: { status: 501, retryable: false },
  REQUEST_TOO_LARGE: { status: 413, retryable: false },
  OPERATION_CONFLICT: { status: 409, retryable: false },
  PAIR_LIMIT: { status: 429, retryable: false },
  PAIR_EXPIRED: { status: 400, retryable: false },
  SUBJECT_MISMATCH: { status: 400, retryable: false },
  EVIDENCE_SCOPE_MISMATCH: { status: 409, retryable: false },
  EVIDENCE_SOURCE_NOT_ALLOWED: { status: 400, retryable: false },
  EVIDENCE_REVOKED: { status: 409, retryable: false },
  DELIVERY_LEASE_EXPIRED: { status: 409, retryable: false },
  DELIVERY_DEVICE_MISMATCH: { status: 403, retryable: false },
  DELIVERY_STATE_CONFLICT: { status: 409, retryable: false },
} as const;
