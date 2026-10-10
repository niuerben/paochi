/** Boundary rules are normative; application adapters must consume them in the next stage. */
export const interactionPolicy = {
  optionAndText: 'OPTION_INTENT_WITH_SUPPLEMENTARY_TEXT',
  textOnly: 'CONTINUE_CONVERSATION_NEVER_CONFIRM_BUSINESS_ACTION',
  textWhenDisabled: 'REJECT_NON_BLANK_TEXT',
  blankSupplement: 'TREAT_AS_ABSENT',
  expiration: 'NOW_GREATER_THAN_OR_EQUAL_EXPIRES_AT',
  validationOrder: [
    'CARD_VERSION',
    'OPEN_STATUS',
    'EXPIRATION',
    'SUBJECT_VERSION',
    'OPTION_AND_TEXT',
    'CONFIRMATION',
  ],
} as const;

export const cardOptionPolicy = {
  'opportunity:choice': ['prepare', 'later', 'dislike', 'like', 'explain'],
  'preparation:review': ['confirm_material', 'revise_material', 'cancel_preparation'],
  'preparation:confirmation': ['confirm_applied', 'revise_material'],
  'offer:choice': [
    'offer_like',
    'offer_dislike',
    'offer_mixed',
    'dismiss',
    'offer_accept',
    'offer_decline',
    'offer_consider',
  ],
  'profile:confirmation': ['confirm_proposal', 'reject_proposal'],
  'application:confirmation': ['confirm_follow_up', 'dismiss'],
  clarification: ['clarify_once', 'clarify_global', 'clarify_no', 'dismiss'],
} as const;
export const confirmationIntents = [
  'confirm_material',
  'confirm_applied',
  'confirm_proposal',
  'confirm_follow_up',
  'offer_accept',
  'offer_decline',
  'clarify_global',
] as const;

/** Paths start at Task.subject. Reverse lookups must be unique and never include siblings. */
export const relatedSubjectPaths = {
  profile: ['self', 'profile'],
  job: ['self', 'profile', 'opportunity[jobId=self.id]'],
  opportunity: ['self', 'profile', 'jobId'],
  preparation: ['self', 'profile', 'jobId', 'opportunityId', 'application[preparationId=self.id]'],
  application: ['self', 'profile', 'jobId', 'preparationId', 'preparationId.opportunityId'],
  offer: [
    'self',
    'profile',
    'applicationId',
    'applicationId.jobId',
    'applicationId.preparationId',
    'applicationId.preparationId.opportunityId',
  ],
  conversation: ['self', 'profile'],
} as const;

export const toolFailureActions = {
  MATERIAL_FIELD_CONFLICT: 'MODEL_CORRECT',
  MATERIAL_FIELD_NOT_FOUND: 'MODEL_CORRECT',
  MATERIAL_MISSING_INPUT: 'MODEL_CORRECT',
  MATERIAL_RESPONSE_MISMATCH: 'MODEL_CORRECT',
  INVALID_INPUT: 'MODEL_CORRECT',
  NOT_FOUND: 'MODEL_CORRECT',
  SUBJECT_MISMATCH: 'MODEL_CORRECT',
  VERSION_CONFLICT: 'MODEL_CORRECT',
  EVIDENCE_REQUIRED: 'MODEL_CORRECT',
  EVIDENCE_REVOKED: 'MODEL_CORRECT',
  EVIDENCE_SCOPE_MISMATCH: 'MODEL_CORRECT',
  EVIDENCE_SOURCE_NOT_ALLOWED: 'MODEL_CORRECT',
  INVALID_CARD: 'MODEL_CORRECT',
  TASK_FINISHED: 'MODEL_CORRECT',
  TOOL_TIMEOUT: 'MODEL_CORRECT',
  SOURCE_UNAVAILABLE: 'MODEL_CORRECT',
  SOURCE_CONTENT_MISSING: 'MODEL_CORRECT',
  SOURCE_CONTENT_TOO_LARGE: 'MODEL_CORRECT',
  TOOL_NOT_ALLOWED: 'FAIL_RUN',
  TOOL_CONFLICT: 'FAIL_RUN',
  TOOL_FAILED: 'FAIL_RUN',
  RELATION_CONFLICT: 'FAIL_RUN',
  INTERNAL_ERROR: 'FAIL_RUN',
  TOOL_BUDGET: 'FAIL_RUN',
  MODEL_BUDGET: 'FAIL_RUN',
  RUN_TIMEOUT: 'FAIL_RUN',
  LEASE_REVOKED: 'STOP_REVOKED',
  RUN_CANCELLED: 'STOP_CANCELLED',
  SERVER_STOPPING: 'RECOVER_SHUTDOWN',
} as const;
export type ToolFailureAction = (typeof toolFailureActions)[keyof typeof toolFailureActions];
export function toolFailureAction(code: string): ToolFailureAction {
  return Object.hasOwn(toolFailureActions, code)
    ? toolFailureActions[code as keyof typeof toolFailureActions]
    : 'FAIL_RUN';
}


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

export const runtimePolicy = {
  /** 默认租约时长 (毫秒) */
  defaultLeaseMs: 30_000,
  /** 单次 Run 总时间预算上限 (毫秒) */
  maxRunDurationMs: 90_000,
  /** 单次 Run 大模型调用轮次上限 */
  maxModelCalls: 5,
  /** 单次 Run 工具调用次数上限 */
  maxToolCalls: 8,
  /** 续租心跳间隔 (毫秒) */
  heartbeatIntervalMs: 10_000,
} as const;

export const recoveryPolicy = {
  blockingCard: 'CURRENT_TASK_OPEN_VALID_CARD',
  unboundOpportunityCard: 'NON_BLOCKING',
  order: [
    'CHECK_CANCELLATION_AND_GENERATION',
    'REPLAY_PENDING_TOOLS',
    'CHECK_BLOCKING_CARDS',
    'MODEL_OR_FINISH',
  ],
  checkBlockingAtPhases: ['MODEL', 'DONE'],
  waitingCommit: ['checkpoint', 'taskStatus', 'runStatus', 'releaseLease'],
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


