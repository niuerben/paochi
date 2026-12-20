import { z } from 'zod';
import { id } from '../foundations/common.js';
import { modelConfigurationInput } from './model-config.js';

export const mistySkyThemeTokensSchema = z.object({
  canvasBg: z.literal('#F5F8FA'),
  leftPaneBg: z.literal('#ECF1F6'),
  detailPaneBg: z.literal('#FFFFFF'),
  floatingPanelBg: z.literal('rgba(242, 246, 250, 0.92)'),
  dividerColor: z.literal('#E2E8F0'),
  textPrimary: z.literal('#334155'),
  accentColor: z.literal('#5B82B8'),
  pillBg: z.literal('#EBF3FC'),
  topBarHeightPx: z.literal(48),
  leftPaneWidthPx: z.literal(300),
  agentFabSizePx: z.literal(44),
  agentDefaultWidthPx: z.literal(380),
});

export type MistySkyThemeTokens = z.infer<typeof mistySkyThemeTokensSchema>;

export const MISTY_SKY_THEME_TOKENS: MistySkyThemeTokens = {
  canvasBg: '#F5F8FA',
  leftPaneBg: '#ECF1F6',
  detailPaneBg: '#FFFFFF',
  floatingPanelBg: 'rgba(242, 246, 250, 0.92)',
  dividerColor: '#E2E8F0',
  textPrimary: '#334155',
  accentColor: '#5B82B8',
  pillBg: '#EBF3FC',
  topBarHeightPx: 48,
  leftPaneWidthPx: 300,
  agentFabSizePx: 44,
  agentDefaultWidthPx: 380,
};

export const webNavTabSchema = z.enum(['direct', 'library', 'interview']);
export type WebNavTab = z.infer<typeof webNavTabSchema>;

export const interviewRoundSchema = z.enum(['written', 'round1', 'round2', 'hr']);
export type InterviewRound = z.infer<typeof interviewRoundSchema>;

export const interviewMasterySchema = z.enum(['unprepared', 'fuzzy', 'mastered']);
export type InterviewMastery = z.infer<typeof interviewMasterySchema>;

export const interviewQuestionSchema = z.object({
  id: z.string().min(1),
  company: z.string().trim().min(1),
  jobTitle: z.string().trim().optional(),
  round: interviewRoundSchema,
  category: z.string().trim().min(1),
  question: z.string().trim().min(1),
  answerOutline: z.string().trim().min(1),
  frequency: z.number().int().min(1).default(1),
  sources: z.array(z.string().trim().min(1)).default([]),
  mastery: interviewMasterySchema.default('unprepared'),
  updatedAt: z.string().optional(),
  companyId: z.string().optional(),
  jobTags: z.array(z.string()).default([]),
  primaryJobTag: z.string().optional(),
  sourcePostId: z.string().optional(),
  evidenceSpan: z.string().optional(),
  provenance: z.enum(['first_hand', 'curated']).optional(),
  relevanceStatus: z.enum(['accepted', 'quarantine', 'rejected']).default('accepted'),
});
export type InterviewQuestion = z.infer<typeof interviewQuestionSchema>;

export const interviewHeatmapRowSchema = z.object({
  topic: z.string().trim().min(1),
  counts: z.object({
    written: z.number().int().min(0).default(0),
    round1: z.number().int().min(0).default(0),
    round2: z.number().int().min(0).default(0),
    hr: z.number().int().min(0).default(0),
  }),
});
export type InterviewHeatmapRow = z.infer<typeof interviewHeatmapRowSchema>;

export const interviewCampaignSchema = z.object({
  company: z.string().trim().min(1),
  jobTitle: z.string().trim().min(1),
  writtenTestSummary: z.string().trim().optional(),
  writtenTestPassHint: z.string().trim().optional(),
  roundHints: z
    .object({
      written: z.string().default(''),
      round1: z.string().default(''),
      round2: z.string().default(''),
      hr: z.string().default(''),
    })
    .default({ written: '', round1: '', round2: '', hr: '' }),
  heatmap: z.array(interviewHeatmapRowSchema).default([]),
  questions: z.array(interviewQuestionSchema).default([]),
  syncedAt: z.string().optional(),
  companyId: z.string().optional(),
  jobTags: z.array(z.string()).default([]),
  primaryJobTag: z.string().optional(),
});
export type InterviewCampaign = z.infer<typeof interviewCampaignSchema>;

export const agentDrawerModeSchema = z.enum(['chat', 'single_analysis', 'multi_compare']);
export type AgentDrawerMode = z.infer<typeof agentDrawerModeSchema>;

export const agentDockViewSchema = z.enum(['chat', 'activity']);
export type AgentDockView = z.infer<typeof agentDockViewSchema>;

export const agentDockSnapSchema = z.enum(['collapsed', 'expanded', 'maximized']);
export type AgentDockSnap = z.infer<typeof agentDockSnapSchema>;

export const agentDockStateSchema = z.object({
  snap: agentDockSnapSchema.default('collapsed'),
  activeView: agentDockViewSchema.default('chat'),
  heightPx: z.number().int().min(200).max(1200).default(340),
  attachedJobIds: z.array(id).default([]),
  mode: agentDrawerModeSchema.default('chat'),
});
export type AgentDockState = z.infer<typeof agentDockStateSchema>;

export const agentDrawerStateSchema = z.object({
  expanded: z.boolean().default(false),
  widthPx: z.number().int().min(320).max(640).default(380),
  position: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  attachedJobIds: z.array(id).default([]),
  mode: agentDrawerModeSchema.default('chat'),
});
export type AgentDrawerState = z.infer<typeof agentDrawerStateSchema>;

export const autopilotConfigSchema = z.object({
  enabled: z.boolean().default(true),
  scheduledSearch: z.boolean().default(true),
  autoFilterLowMatch: z.boolean().default(true),
  prebuildResume: z.boolean().default(true),
  autoFollowUp: z.boolean().default(true),
});
export type AutopilotConfig = z.infer<typeof autopilotConfigSchema>;

export const dragPayloadSchema = z.object({
  sourceTab: webNavTabSchema,
  jobIds: z.array(id).min(1),
});
export type DragPayload = z.infer<typeof dragPayloadSchema>;

export const dropTargetSchema = z.enum(['basket', 'agent_drawer', 'detail_pane']);
export type DropTarget = z.infer<typeof dropTargetSchema>;

export const batchQueueActionSchema = z.enum(['batch_apply', 'agent_screen', 'archive', 'clear']);
export type BatchQueueAction = z.infer<typeof batchQueueActionSchema>;

export const batchQueueStateSchema = z.object({
  selectedJobIds: z.array(id).default([]),
  queuedJobIds: z.array(id).default([]),
  anchorJobId: id.nullable().default(null),
  sending: z.boolean().default(false),
  completedCount: z.number().int().min(0).default(0),
  totalCount: z.number().int().min(0).default(0),
});
export type BatchQueueState = z.infer<typeof batchQueueStateSchema>;

export const webSettingsSectionSchema = z.enum(['delivery', 'ai']);
export type WebSettingsSection = z.infer<typeof webSettingsSectionSchema>;

export const agentRuntimeTypeSchema = z.enum(['paochi', 'codex']);
export type AgentRuntimeType = z.infer<typeof agentRuntimeTypeSchema>;

export const codexReasoningEffortSchema = z.enum(['low', 'medium', 'high']);
export type CodexReasoningEffort = z.infer<typeof codexReasoningEffortSchema>;

export const codexModelSourceSchema = z.enum(['codex', 'magpie']);
export type CodexModelSource = z.infer<typeof codexModelSourceSchema>;

export const codexModelOptionSchema = z.object({
  slug: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  source: codexModelSourceSchema,
  supportedReasoningLevels: z.array(z.string()).optional(),
  defaultReasoningLevel: codexReasoningEffortSchema.nullable().optional(),
});
export type CodexModelOption = z.infer<typeof codexModelOptionSchema>;

export const codexRuntimeConfigSchema = z.object({
  modelSlug: z.string().trim().min(1).default('gpt-6.1-sol'),
  reasoningEffort: codexReasoningEffortSchema.default('medium'),
});
export type CodexRuntimeConfig = z.infer<typeof codexRuntimeConfigSchema>;

export const codexCatalogStateSchema = z.object({
  connected: z.boolean().default(false),
  cliVersion: z.string().optional(),
  models: z.array(codexModelOptionSchema).default([]),
  syncedAt: z.string().optional(),
});
export type CodexCatalogState = z.infer<typeof codexCatalogStateSchema>;

export const webSettingsSchema = z.object({
  activeSection: webSettingsSectionSchema.default('delivery'),
  open: z.boolean().default(false),
  delivery: z.object({
    defaultResumeName: z.string().trim().min(1).max(200).default('默认简历'),
    batchIntervalMs: z.number().int().min(500).max(30000).default(2500),
    confirmBeforeDirectApply: z.boolean().default(true),
  }),
  ai: z.object({
    activeRuntime: agentRuntimeTypeSchema.default('paochi'),
    modelConfig: modelConfigurationInput.optional(),
    codexConfig: codexRuntimeConfigSchema.default({
      modelSlug: 'gpt-6.1-sol',
      reasoningEffort: 'medium',
    }),
    greetingTemplate: z.string().max(2000).default(''),
    selectionActions: z.array(z.string().trim().min(1).max(32)).max(5).default([]),
  }),
});
export type WebSettings = z.infer<typeof webSettingsSchema>;

export const webWorkbenchStateSchema = z.object({
  activeTab: webNavTabSchema.default('direct'),
  activeJobId: id.nullable().default(null),
  agentDrawer: agentDrawerStateSchema,
  agentDock: agentDockStateSchema.optional(),
  autopilot: autopilotConfigSchema.optional(),
  batchQueue: batchQueueStateSchema,
  settings: webSettingsSchema,
});
export type WebWorkbenchState = z.infer<typeof webWorkbenchStateSchema>;
