import { describe, expect, it } from 'vitest';
import {
  MISTY_SKY_THEME_TOKENS,
  messageInput, messageSchema,
  agentDockStateSchema,
  agentDrawerStateSchema,
  agentRuntimeTypeSchema,
  autopilotConfigSchema,
  batchQueueActionSchema,
  batchQueueStateSchema,
  codexCatalogStateSchema,
  codexReasoningEffortSchema,
  dragPayloadSchema,
  dropTargetSchema,
  interviewCampaignSchema,
  interviewMasterySchema,
  interviewRoundSchema,
  mistySkyThemeTokensSchema,
  webNavTabSchema,
  webSettingsSchema,
  webWorkbenchStateSchema,
} from '@paochi/contracts';
import { interviewSourceSchema, fetchInterviewOutput } from '../src/system/api.js';

describe('Web workbench contracts', () => {
  it('accepts zcmima and optional curated provenance without breaking old shape', () => {
    expect(interviewSourceSchema.parse('zcmima')).toBe('zcmima');
    const output = fetchInterviewOutput.parse({
      campaign: { company: '影石', jobTitle: '总账实习生', questions: [] },
      postsImported: 1,
      sourceStats: { zcmima: { fetched: 4, accepted: 2 } },
    });
    expect(output.sourceStats.zcmima.accepted).toBe(2);
  });
  it('validates Misty Sky theme tokens', () => {
    const parsed = mistySkyThemeTokensSchema.parse(MISTY_SKY_THEME_TOKENS);
    expect(parsed.canvasBg).toBe('#F5F8FA');
    expect(parsed.leftPaneBg).toBe('#ECF1F6');
    expect(parsed.detailPaneBg).toBe('#FFFFFF');
    expect(parsed.accentColor).toBe('#5B82B8');
    expect(parsed.pillBg).toBe('#EBF3FC');
    expect(parsed.topBarHeightPx).toBe(48);
    expect(parsed.leftPaneWidthPx).toBe(300);
    expect(parsed.agentFabSizePx).toBe(44);
    expect(parsed.agentDefaultWidthPx).toBe(380);
  });

  it('defaults Agent floating drawer to collapsed state', () => {
    const state = agentDrawerStateSchema.parse({});
    expect(state.expanded).toBe(false);
    expect(state.widthPx).toBe(380);
    expect(state.mode).toBe('chat');
    expect(state.attachedJobIds).toEqual([]);
  });

  it('validates drag payload and drop targets for drag-to-apply and Agent analysis', () => {
    const jobId1 = '11111111-1111-4111-8111-111111111111';
    const jobId2 = '22222222-2222-4222-8222-222222222222';
    const payload = dragPayloadSchema.parse({
      sourceTab: webNavTabSchema.parse('library'),
      jobIds: [jobId1, jobId2],
    });
    expect(payload.jobIds).toHaveLength(2);
    expect(dropTargetSchema.parse('basket')).toBe('basket');
    expect(dropTargetSchema.parse('agent_drawer')).toBe('agent_drawer');
    expect(dropTargetSchema.parse('detail_pane')).toBe('detail_pane');
  });

  it('validates batch queue state and actions', () => {
    const queue = batchQueueStateSchema.parse({
      selectedJobIds: ['11111111-1111-4111-8111-111111111111'],
      queuedJobIds: ['11111111-1111-4111-8111-111111111111'],
      sending: false,
    });
    expect(queue.selectedJobIds).toHaveLength(1);
    expect(batchQueueActionSchema.options).toEqual([
      'batch_apply',
      'agent_screen',
      'archive',
      'clear',
    ]);
  });

  it('merges delivery rules and AI configuration under settings', () => {
    const settings = webSettingsSchema.parse({
      activeSection: 'ai',
      open: true,
      delivery: {
        defaultResumeName: '后端开发_定制版',
        batchIntervalMs: 3000,
        confirmBeforeDirectApply: true,
      },
      ai: {
        modelConfig: {
          key: 'sk-test-key',
          model: 'gpt-4o-mini',
          baseUrl: 'https://api.openai.com/v1',
        },
        greetingTemplate: '您好，我对贵司岗位很感兴趣',
        selectionActions: ['匹配度', '拆解要求'],
      },
    });
    expect(settings.activeSection).toBe('ai');
    expect(settings.ai.modelConfig?.model).toBe('gpt-4o-mini');
    expect(settings.delivery.batchIntervalMs).toBe(3000);
  });

  it('defaults Agent bottom dock to collapsed state and chat view', () => {
    const dock = agentDockStateSchema.parse({});
    expect(dock.snap).toBe('collapsed');
    expect(dock.activeView).toBe('chat');
    expect(dock.heightPx).toBe(340);

    const autopilot = autopilotConfigSchema.parse({});
    expect(autopilot.enabled).toBe(true);
    expect(autopilot.scheduledSearch).toBe(true);
  });

  it('validates complete web workbench state', () => {
    const workbench = webWorkbenchStateSchema.parse({
      activeTab: 'direct',
      activeJobId: null,
      agentDrawer: {},
      batchQueue: {},
      settings: {
        delivery: {},
        ai: {},
      },
    });
    expect(workbench.activeTab).toBe('direct');
    expect(workbench.agentDrawer.expanded).toBe(false);
    expect(workbench.settings.activeSection).toBe('delivery');
    expect(workbench.settings.ai.activeRuntime).toBe('paochi');
    expect(workbench.settings.ai.codexConfig.reasoningEffort).toBe('medium');
  });

  it('validates dual-agent runtime selection and Codex + Magpie model catalog', () => {
    expect(agentRuntimeTypeSchema.parse('codex')).toBe('codex');
    expect(codexReasoningEffortSchema.parse('high')).toBe('high');

    const catalog = codexCatalogStateSchema.parse({
      connected: true,
      models: [
        { slug: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', source: 'codex', defaultReasoningLevel: 'medium' },
        { slug: 'agentrouter/claude-opus-4-8', displayName: 'Claude Opus 4.8', source: 'magpie', defaultReasoningLevel: null },
      ],
    });
    expect(catalog.models).toHaveLength(2);
    expect(catalog.models[1]?.source).toBe('magpie');
  });

  it('validates interview prep campaign, round filter, heatmap, and mastery states', () => {
    expect(webNavTabSchema.parse('interview')).toBe('interview');
    expect(interviewRoundSchema.options).toEqual(['written', 'round1', 'round2', 'hr']);
    expect(interviewMasterySchema.options).toEqual(['unprepared', 'fuzzy', 'mastered']);

    const campaign = interviewCampaignSchema.parse({
      company: '字节跳动',
      jobTitle: 'Agent 研发实习生',
      writtenTestSummary: '牛客网 ACM 模式（90 分钟）',
      roundHints: {
        written: 'ACM 编程 · 边界复杂度',
        round1: '手撕 Medium · RAG/基础',
        round2: 'Agent 状态机 · 架构深挖',
        hr: '稳定性 · 实习时长',
      },
      heatmap: [
        { topic: 'Agent 架构与状态机容错', counts: { written: 2, round1: 5, round2: 9, hr: 1 } },
      ],
      questions: [
        {
          id: 'q-1',
          company: '字节跳动',
          jobTitle: 'Agent 研发实习生',
          round: 'round2',
          category: '系统设计',
          question: 'Multi-Agent 编排中如何设计状态机容错与 Tool Call 失败重试机制？',
          answerOutline: '1. 状态图落盘 Checkpoint；2. 区分超时与 Schema 报错；3. 写工具幂等键。',
          frequency: 6,
          sources: ['牛客', '掘金'],
        },
      ],
    });
    expect(campaign.questions[0]?.mastery).toBe('unprepared');
    expect(campaign.heatmap[0]?.counts.round2).toBe(9);
  });
});

it('保留 Codex 消息参数和归属并兼容旧消息', () => {
  const input = { text: '你好', runtimeType: 'codex', modelSlug: 'gpt-6.3-astra', reasoningEffort: 'medium' };
  expect(messageInput.parse(input)).toEqual(input);
  expect(messageInput.safeParse({ ...input, reasoningEffort: 'invalid' }).success).toBe(false);
  const now = new Date().toISOString();
  const old = { id: crypto.randomUUID(), version: 1, sessionId: crypto.randomUUID(), createdAt: now,
    updatedAt: now, role: 'assistant', text: '你好' };
  expect(messageSchema.parse(old)).toEqual(old);
  const msg = { ...old, runtimeType: 'codex', modelLabel: input.modelSlug, codexThreadId: crypto.randomUUID() };
  expect(messageSchema.parse(msg)).toEqual(msg);
});
