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
  'task:review': ['confirm_material', 'revise_material', 'cancel_task'],
  'task:confirmation': ['confirm_applied', 'revise_material'],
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

/** Paths start at WorkItem.subject. Reverse lookups must be unique and never include siblings. */
export const relatedSubjectPaths = {
  profile: ['self', 'profile'],
  job: ['self', 'profile', 'opportunity[jobId=self.id]'],
  opportunity: ['self', 'profile', 'jobId'],
  task: ['self', 'profile', 'jobId', 'opportunityId', 'application[taskId=self.id]'],
  application: ['self', 'profile', 'jobId', 'taskId', 'taskId.opportunityId'],
  offer: [
    'self',
    'profile',
    'applicationId',
    'applicationId.jobId',
    'applicationId.taskId',
    'applicationId.taskId.opportunityId',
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
