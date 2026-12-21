import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Inbox } from 'lucide-react';
import type {
  AgentDockSnap,
  AgentDockView,
  AgentRuntimeType,
  AuthCredentialsInput,
  AuthUser,
  AutopilotConfig,
  CodexCatalogState,
  CodexRuntimeConfig,
  InterviewCampaign,
  InterviewMastery,
  InterviewQuestion,
  Message,
  ModelConfiguration,
  ResumeLibraryItem,
  WebNavTab,
  WebSettings,
} from '@paochi/contracts';
import { codexCatalogStateSchema } from '@paochi/contracts';
import { PaochiClient, SyncSubscriber } from '@paochi/sdk';
import { AccountCard, type AccountMenuTarget } from '../cards/AccountCard.tsx';
import { AuthModal } from '../cards/AuthModal.tsx';
import { DirectApplyFeed } from '../cards/DirectApplyFeed.tsx';
import { InterviewBankPanel } from '../cards/InterviewBankPanel.tsx';
import { JobLibraryPanel, type JobStatusFilter } from '../cards/JobLibraryPanel.tsx';
import { JobDetailPane } from '../cards/JobDetailPane.tsx';
import type { InterviewFetchDiagnostics } from '../cards/InterviewCampaignPanel.tsx';
import { ResumeLibraryModal } from '../cards/ResumeLibraryModal.tsx';
import { SettingsModal, type ModalTab } from '../cards/SettingsModal.tsx';
import { AgentFloatingDrawer } from './AgentFloatingDrawer.tsx';
import { BatchQueueDock } from './BatchQueueDock.tsx';
import {
  DEFAULT_CODEX_MODELS,
  type AgentChatMessage,
  type AutonomousTaskItem,
  type CruiseLogEntry,
  type DutySlot,
  type WebJobItem,
} from '../data/workbench-data.ts';
import {
  mistySkyTokens,
  MISTY_SKY_EASING,
  MISTY_SKY_SUCCESS_BG,
  MISTY_SKY_SUCCESS_TEXT,
  MISTY_SKY_TEXT_MUTED,
  MISTY_SKY_TEXT_SECONDARY,
} from '../theme/misty-sky.ts';

const RUNTIME_STORAGE_KEY = 'paochi.dual_runtime.v1';
const INTERVIEW_STORAGE_KEY = 'paochi.interview_campaigns.v1';

function interviewKeyFor(company: string, jobTitle: string) {
  return `${company.trim()}::${jobTitle.trim()}`;
}

function inferFrontendJobTags(jobTitle: string): string[] {
  const v = jobTitle.toLowerCase();
  const tags: string[] = [];
  if (/总账|财务|会计|跨境/.test(v)) tags.push(/跨境/.test(v) ? 'cross_border_finance' : 'finance');
  if (/agent|智能体/.test(v)) tags.push('agent');
  if (/ai应用|人工智能应用/.test(v)) tags.push('ai_application');
  if (/大模型|llm|infra/.test(v)) tags.push('llm_infra');
  if (/后端|服务端|backend/.test(v)) tags.push('backend');
  if (/前端|frontend/.test(v)) tags.push('frontend');
  return tags;
}

function resolveInterviewCampaign(
  campaigns: Record<string, InterviewCampaign>,
  company: string,
  jobTitle: string,
): InterviewCampaign | null {
  const exact = campaigns[interviewKeyFor(company, jobTitle)];
  if (exact && exact.questions.length > 0) return exact;
  const companyNorm = company.trim().toLowerCase();
  const targetTags = new Set(inferFrontendJobTags(jobTitle));
  if (targetTags.size > 0) {
    const byTag = Object.values(campaigns).find(
      (c) =>
        c.questions.length > 0
        && c.company.trim().toLowerCase() === companyNorm
        && (c.jobTags ?? []).some((t) => targetTags.has(t.toLowerCase())),
    );
    if (byTag) return byTag;
  }
  return exact ?? null;
}

function loadStoredInterviewCampaigns(): Record<string, InterviewCampaign> {
  try {
    const raw = window.localStorage.getItem(INTERVIEW_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, InterviewCampaign>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveStoredInterviewCampaigns(next: Record<string, InterviewCampaign>) {
  try {
    window.localStorage.setItem(INTERVIEW_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

interface StoredDualRuntimeState {
  activeRuntime?: AgentRuntimeType;
  codexConfig?: CodexRuntimeConfig;
}

function loadStoredDualRuntime(): StoredDualRuntimeState {
  try {
    const raw = window.localStorage.getItem(RUNTIME_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredDualRuntimeState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveStoredDualRuntime(next: StoredDualRuntimeState) {
  try {
    window.localStorage.setItem(RUNTIME_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

const EMPTY_DUTY_SLOTS: DutySlot[] = Array.from({ length: 12 }, (_, idx) => {
  const start = String(idx * 2).padStart(2, '0');
  const end = String((idx + 1) * 2).padStart(2, '0');
  return { hourLabel: `${start}:00`, density: 0, summary: `${start}:00–${end}:00 暂无任务` };
});

export function WorkbenchShell() {
  const [activeTab, setActiveTab] = useState<WebNavTab>('direct');
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [jobs, setJobs] = useState<WebJobItem[]>([]);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [anchorJobId, setAnchorJobId] = useState<string | null>(null);
  const [queuedJobIds, setQueuedJobIds] = useState<string[]>([]);
  const [isDraggingJob, setIsDraggingJob] = useState(false);
  const [basketDropActive, setBasketDropActive] = useState(false);
  const [detailDropActive, setDetailDropActive] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ sending: boolean; done: number; total: number }>({
    sending: false,
    done: 0,
    total: 0,
  });

  // 7x24 perception states (isolated per user from backend state)
  const [pulsePopoverOpen, setPulsePopoverOpen] = useState(false);
  const [hoveredSlot, setHoveredSlot] = useState<DutySlot | null>(null);
  const [autopilotPopoverOpen, setAutopilotPopoverOpen] = useState(false);
  const [taskBarVisible, setTaskBarVisible] = useState(true);
  const [tasks, setTasks] = useState<(AutonomousTaskItem & { failed?: boolean })[]>([]);
  const [autopilot, setAutopilot] = useState<AutopilotConfig>({
    enabled: true,
    scheduledSearch: true,
    autoFilterLowMatch: true,
    prebuildResume: true,
    autoFollowUp: true,
  });
  const [quietModeEnabled, setQuietModeEnabled] = useState(false);
  const [libraryStatusFilter, setLibraryStatusFilter] = useState<JobStatusFilter>('ALL');
  const [libraryPage, setLibraryPage] = useState(1);
  const [libraryPageJobs, setLibraryPageJobs] = useState<WebJobItem[]>([]);
  const [jobCount, setJobCount] = useState(0);
  const [libraryTotal, setLibraryTotal] = useState(0);
  const [libraryOpenCount, setLibraryOpenCount] = useState(0);
  const [libraryClosedCount, setLibraryClosedCount] = useState(0);
  const [libraryRefreshTick, setLibraryRefreshTick] = useState(0);
  const [recommendedJobs, setRecommendedJobs] = useState<WebJobItem[]>([]);
  const [interviewCampaigns, setInterviewCampaigns] = useState<Record<string, InterviewCampaign>>(() =>
    loadStoredInterviewCampaigns(),
  );
  const [fetchingInterviewKey, setFetchingInterviewKey] = useState<string | null>(null);
  const [interviewDiagnostics, setInterviewDiagnostics] = useState<Record<string, InterviewFetchDiagnostics>>({});

  useEffect(() => {
    saveStoredInterviewCampaigns(interviewCampaigns);
  }, [interviewCampaigns]);

  const allInterviewQuestions = useMemo<InterviewQuestion[]>(() => {
    const seen = new Set<string>();
    const list: InterviewQuestion[] = [];
    for (const campaign of Object.values(interviewCampaigns)) {
      for (const q of campaign.questions) {
        if (seen.has(q.id)) continue;
        seen.add(q.id);
        list.push(q);
      }
    }
    return list;
  }, [interviewCampaigns]);

  const handleUpdateInterviewMastery = (questionId: string, next: InterviewMastery) => {
    setInterviewCampaigns((prev) => {
      const updated: Record<string, InterviewCampaign> = {};
      for (const [key, campaign] of Object.entries(prev)) {
        updated[key] = {
          ...campaign,
          questions: campaign.questions.map((q) => (q.id === questionId ? { ...q, mastery: next } : q)),
        };
      }
      return updated;
    });
    if (authUser) void sdkClient.updateInterviewMastery(questionId, next).catch(() => {});
  };

  // Single-thread bottom Agent dock (send-to-expand, drag resize, pull-to-top, default view = chat)
  const [dockSnap, setDockSnap] = useState<AgentDockSnap>('collapsed');
  const [dockView, setDockView] = useState<AgentDockView>('chat');
  const [dockHeightPx, setDockHeightPx] = useState<number>(340);
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [preferenceText, setPreferenceText] = useState('');
  const [resumeText, setResumeText] = useState('');
  const [modelConfigured, setModelConfigured] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<ModalTab>('delivery');
  const [resumeLibrary, setResumeLibrary] = useState<ResumeLibraryItem[]>([]);
  const [resumeLibraryOpen, setResumeLibraryOpen] = useState(false);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [isDraggingPdf, setIsDraggingPdf] = useState(false);
  const pdfDragDepthRef = useRef(0);
  const coldStartTriggeredForRef = useRef<string | null>(null);

  const sdkClient = useMemo(() => new PaochiClient({ baseUrl: '' }), []);

  const formatLocalTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  };

  const mapServerJobToWeb = (
    job: Awaited<ReturnType<typeof sdkClient.getState>>['jobs'][number],
    matchScore = job.matchScore ?? 0,
    recommended = false,
  ): WebJobItem => ({
    id: job.id,
    title: job.title,
    company: job.company,
    salary:
      typeof job.salary === 'string'
        ? job.salary
        : job.salary && typeof job.salary === 'object' && job.salary.status === 'known'
          ? job.salary.value
          : '面议',
    location: job.locations[0] ?? '未知',
    matchScore,
    tags: job.categories.slice(0, 4),
    recommended,
    applied: false,
    archived: job.status === 'CLOSED',
    updatedAt: `${formatLocalTime(job.updatedAt)} 捕获`,
    jdSummary:
      job.text
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length > 8 && !l.startsWith('【'))
        ?.slice(0, 120) ?? job.text.slice(0, 120),
    jdFull: job.text,
    sourceUrl: job.detailUrl ?? job.url,
  });

  const applyServerState = (state: Awaited<ReturnType<typeof sdkClient.getState>>) => {
    setPreferenceText(state.preference.promptText);
    setResumeText(state.resume.content);
    setModelConfigured(state.modelConfigured);

    const mappedJobs: WebJobItem[] = state.jobs.map((job) => mapServerJobToWeb(job));
    setJobs(mappedJobs);
    if (mappedJobs.length < 100) setJobCount(mappedJobs.length);
    setActiveJobId((prev) => prev ?? mappedJobs[0]?.id ?? null);

    const mappedTasks: (AutonomousTaskItem & { failed?: boolean })[] = state.tasks
      .filter((t) => {
        if (t.type !== 'SEARCH_JOB') return true;
        const payload = (t.payload ?? {}) as { scannedCompanies?: string[]; importedCount?: number; pushedCount?: number };
        if (t.status === 'QUEUED' && !t.error) return false;
        if (t.status === 'SUCCEEDED' && (!Array.isArray(payload.scannedCompanies) || payload.scannedCompanies.length === 0)) {
          return false;
        }
        return true;
      })
      .map((t) => {
        const payload = (t.payload ?? {}) as {
          scannedCompanies?: string[];
          importedCount?: number;
          pushedCount?: number;
          skippedCount?: number;
          text?: string;
        };
        let title = `${t.type} · ${t.reason}`;
        if (t.type === 'SEARCH_JOB') {
          const companies = Array.isArray(payload.scannedCompanies) ? payload.scannedCompanies : [];
          const preview =
            companies.length > 0
              ? `${companies.slice(0, 2).join('、')}${companies.length > 2 ? ` 等 ${companies.length} 家` : ''}`
              : t.reason === 'COLD_START'
                ? '冷启动搜岗'
                : '定时搜索';
          const stats =
            t.status === 'SUCCEEDED'
              ? ` · 入库 ${payload.importedCount ?? 0} 岗 · 精选 +${payload.pushedCount ?? 0}${
                  payload.skippedCount ? ` · 跳过 ${payload.skippedCount}` : ''
                }`
              : '';
          title = `搜索岗位：${preview}${stats}`;
        } else if (t.type === 'RECOMMEND_JOB') {
          title = `精选推荐：${t.reason}`;
        } else if (t.type === 'MAIN') {
          const message = payload.text || t.reason;
          title = `对话：${message.slice(0, 24)}${message.length > 24 ? '…' : ''}`;
        }
        return {
          id: t.id,
          title,
          failed: t.status === 'FAILED',
          status: t.status === 'RUNNING' ? 'running' : t.status === 'QUEUED' ? 'queued' : 'done',
          statusLabel:
            t.status === 'RUNNING'
              ? '进行中'
              : t.status === 'QUEUED'
                ? t.error === 'RUN_TIMEOUT' ? '超时待续' : '排队中'
                : formatLocalTime(t.updatedAt),
          updatedAt: t.updatedAt,
        };
      });
    setTasks(mappedTasks);

    setMessages(
      state.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          id: m.id,
          role: m.role as 'user' | 'assistant',
          runtimeType: m.runtimeType,
          modelLabel: m.modelLabel,
          content: m.text,
          timestamp: m.createdAt,
        })),
    );
  };

  const loadRecommendationsAndCruise = async () => {
    try {
      const [recs, cruise, resumes] = await Promise.all([
        sdkClient.listRecommendations(),
        sdkClient.getCruiseSettings(),
        sdkClient.listResumes().catch(() => [] as ResumeLibraryItem[]),
      ]);
      setResumeLibrary(resumes);
      if (resumes[0]) {
        setSettings((prev) => ({
          ...prev,
          delivery: { ...prev.delivery, defaultResumeName: resumes[0]!.fileName },
        }));
      }
      setQuietModeEnabled(cruise.quietModeEnabled);
      setAutopilot({
        enabled: cruise.enabled,
        scheduledSearch: cruise.scheduledSearch,
        autoFilterLowMatch: cruise.autoFilterLowMatch,
        prebuildResume: cruise.prebuildResume,
        autoFollowUp: cruise.autoFollowUp,
      });
      const recItems = recs
        .filter((r) => r.job)
        .map((r) => mapServerJobToWeb(r.job!, Math.round(r.job!.matchScore ?? r.score), true));
      setRecommendedJobs(recItems);
      setLibraryRefreshTick((t) => t + 1);
    } catch {
      // Backend offline
    }
  };

  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      try {
        const [state, me] = await Promise.all([sdkClient.getState(), sdkClient.getAuthMe()]);
        if (!active) return;
        setAuthUser(me.user);
        applyServerState(state);
        if (me.user) {
          await loadRecommendationsAndCruise();
          if (state.jobs.length === 0 && coldStartTriggeredForRef.current !== me.user.id) {
            coldStartTriggeredForRef.current = me.user.id;
            await sdkClient.triggerCruise('COLD_START').catch(() => {});
            const nextState = await sdkClient.getState().catch(() => null);
            if (active && nextState) applyServerState(nextState);
            if (active) await loadRecommendationsAndCruise();
          }
        } else {
          setRecommendedJobs([]);
        }
      } catch {
        // Backend offline in standalone preview mode
      }
    };
    void hydrate();

    let refreshing = false;
    let pendingState = false;
    let pendingRecs = false;
    let pendingLibrary = false;

    const flushSyncRefresh = async () => {
      if (!active || refreshing) return;
      refreshing = true;
      try {
        while (active && (pendingState || pendingRecs || pendingLibrary)) {
          const doState = pendingState;
          const doRecs = pendingRecs;
          const doLibrary = pendingLibrary;
          pendingState = false;
          pendingRecs = false;
          pendingLibrary = false;
          if (doLibrary) setLibraryRefreshTick((n) => n + 1);
          const jobs: Array<Promise<unknown>> = [];
          if (doState) {
            jobs.push(sdkClient.getState().then(state => { if (active) applyServerState(state); }).catch(() => {}));
          }
          if (doRecs) {
            jobs.push(loadRecommendationsAndCruise().catch(() => {}));
          }
          if (jobs.length > 0) await Promise.all(jobs);
        }
      } finally {
        refreshing = false;
      }
    };

    const subscriber = new SyncSubscriber(sdkClient, {
      intervalMs: 2500,
      onEvents: (events) => {
        if (!active) return;
        let needState = false;
        let needRecs = false;
        let needLibrary = false;
        for (const ev of events) {
          if (ev.entityKind === 'task' || ev.entityKind === 'job' || ev.entityKind === 'recommendation') {
            needLibrary = true;
            needState = true;
            if (ev.entityKind !== 'job') needRecs = true;
          } else if (ev.entityKind === 'preference') {
            setPreferenceText((ev.data as { promptText: string }).promptText);
          } else if (ev.entityKind === 'resume') {
            setResumeText((ev.data as { content: string }).content);
          } else if (ev.entityKind === 'message') {
            const msg = ev.data as Message;
            if (msg.role === 'user' || msg.role === 'assistant') {
              setMessages((prev) => {
                if (prev.some((m) => m.id === msg.id)) return prev;
                if (msg.role === 'user') {
                  const localIdx = prev.findIndex(
                    (m) => m.id.startsWith('local-') && m.role === 'user' && m.content === msg.text,
                  );
                  if (localIdx !== -1) {
                    const next = [...prev];
                    next[localIdx] = {
                      ...next[localIdx],
                      id: msg.id,
                      runtimeType: msg.runtimeType,
                      modelLabel: msg.modelLabel,
                      timestamp: msg.createdAt,
                    };
                    return next;
                  }
                }
                return [
                  ...prev,
                  {
                    id: msg.id,
                    role: msg.role as 'user' | 'assistant',
                    runtimeType: msg.runtimeType,
                    modelLabel: msg.modelLabel,
                    content: msg.text,
                    timestamp: msg.createdAt,
                  },
                ];
              });
            }
          }
        }
        if (needState || needRecs || needLibrary) {
          pendingState = pendingState || needState;
          pendingRecs = pendingRecs || needRecs;
          pendingLibrary = pendingLibrary || needLibrary;
          void flushSyncRefresh();
        }
      },
    });
    subscriber.start();
    return () => {
      active = false;
      subscriber.stop();
    };
  }, [sdkClient, authUser?.id]);

  useEffect(() => {
    if (!authUser) {
      setLibraryPageJobs([]);
      setLibraryTotal(0);
      setLibraryOpenCount(0);
      setLibraryClosedCount(0);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const pageData = await sdkClient.listJobs({
          status: libraryStatusFilter,
          keyword: libraryQuery,
          limit: 20,
          offset: (libraryPage - 1) * 20,
        });
        if (cancelled) return;
        setLibraryPageJobs(pageData.items.map((j) => mapServerJobToWeb(j)));
        setLibraryTotal(pageData.total);
        if (!libraryQuery.trim()) setJobCount(pageData.openCount + pageData.closedCount);
        setLibraryOpenCount(pageData.openCount);
        setLibraryClosedCount(pageData.closedCount);
      } catch {
        // Ignore offline errors
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sdkClient, authUser?.id, activeTab, libraryStatusFilter, libraryQuery, libraryPage, libraryRefreshTick]);

  useEffect(() => {
    setSelectedJobIds([]);
  }, [activeTab]);

  useEffect(() => {
    const hasFiles = (e: globalThis.DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      pdfDragDepthRef.current += 1;
      setIsDraggingPdf(true);
    };
    const onDragOver = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      pdfDragDepthRef.current = Math.max(0, pdfDragDepthRef.current - 1);
      if (pdfDragDepthRef.current === 0) setIsDraggingPdf(false);
    };
    const onDrop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      pdfDragDepthRef.current = 0;
      setIsDraggingPdf(false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const [settings, setSettings] = useState<WebSettings>(() => {
    const stored = loadStoredDualRuntime();
    return {
      activeSection: 'delivery',
      open: false,
      delivery: {
        defaultResumeName: '全栈研发_通用简历.pdf',
        batchIntervalMs: 2500,
        confirmBeforeDirectApply: true,
      },
      ai: {
        activeRuntime: stored.activeRuntime ?? 'paochi',
        codexConfig: stored.codexConfig ?? {
          modelSlug: DEFAULT_CODEX_MODELS[0]?.slug ?? 'gpt-6.1-sol',
          reasoningEffort: 'medium',
        },
        greetingTemplate: '',
        selectionActions: ['匹配度', '拆解要求'],
      },
    };
  });

  const [codexCatalog, setCodexCatalog] = useState<CodexCatalogState>({
    connected: false,
    models: DEFAULT_CODEX_MODELS,
  });
  const [refreshingCodex, setRefreshingCodex] = useState(false);

  const handleRefreshCodexModels = async (refresh = true) => {
    setRefreshingCodex(true);
    try {
      const resp = await fetch(`/api/runtimes/codex/models${refresh ? '?refresh=1' : ''}`);
      if (resp.ok) {
        const parsed = codexCatalogStateSchema.safeParse(await resp.json());
        if (parsed.success && parsed.data.models.length > 0) {
          setCodexCatalog(parsed.data);
          return;
        }
      }
      setCodexCatalog((prev) => ({
        ...prev,
        models: prev.models.length > 0 ? prev.models : DEFAULT_CODEX_MODELS,
        syncedAt: new Date().toISOString(),
      }));
    } catch {
      setCodexCatalog((prev) => ({
        ...prev,
        models: prev.models.length > 0 ? prev.models : DEFAULT_CODEX_MODELS,
        syncedAt: new Date().toISOString(),
      }));
    } finally {
      setRefreshingCodex(false);
    }
  };

  useEffect(() => {
    void handleRefreshCodexModels(false);
  }, []);

  useEffect(() => {
    saveStoredDualRuntime({
      activeRuntime: settings.ai.activeRuntime,
      codexConfig: settings.ai.codexConfig,
    });
  }, [settings.ai.activeRuntime, settings.ai.codexConfig]);

  const handleSelectRuntime = (runtime: AgentRuntimeType) => {
    setSettings((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        activeRuntime: runtime,
      },
    }));
  };

  const handleSelectCodexModel = (modelSlug: string) => {
    const matched = codexCatalog.models.find((m) => m.slug === modelSlug);
    setSettings((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        activeRuntime: 'codex',
        codexConfig: {
          modelSlug,
          reasoningEffort: matched?.defaultReasoningLevel ?? prev.ai.codexConfig?.reasoningEffort ?? 'medium',
        },
      },
    }));
  };

  const handleApplyCodexConfig = (config: CodexRuntimeConfig) => {
    setSettings((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        activeRuntime: 'codex',
        codexConfig: config,
      },
    }));
  };

  const visibleTabJobs = activeTab === 'direct' ? recommendedJobs : libraryPageJobs;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        setSelectedJobIds(visibleTabJobs.map((j) => j.id));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleTabJobs]);

  const allKnownJobs = useMemo(() => {
    const map = new Map<string, WebJobItem>();
    for (const j of [...recommendedJobs, ...libraryPageJobs, ...jobs]) {
      if (!map.has(j.id)) map.set(j.id, j);
    }
    return Array.from(map.values());
  }, [recommendedJobs, libraryPageJobs, jobs]);

  const activeJob = visibleTabJobs.find(j => j.id === activeJobId) ?? visibleTabJobs[0] ?? null;

  const handleToggleCheck = (jobId: string, shiftKey: boolean) => {
    if (shiftKey && anchorJobId) {
      const ids = visibleTabJobs.map((j) => j.id);
      const start = ids.indexOf(anchorJobId);
      const end = ids.indexOf(jobId);
      if (start !== -1 && end !== -1) {
        const [from, to] = start <= end ? [start, end] : [end, start];
        const range = ids.slice(from, to + 1);
        setSelectedJobIds((prev) => Array.from(new Set([...prev, ...range])));
        return;
      }
    }
    setAnchorJobId(jobId);
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId],
    );
  };

  const handleDragStartJob = (e: DragEvent<HTMLDivElement>, jobId: string) => {
    const payloadIds = selectedJobIds.includes(jobId) ? selectedJobIds : [jobId];
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('application/x-paochi-jobs', JSON.stringify({ sourceTab: activeTab, jobIds: payloadIds }));
    setIsDraggingJob(true);
    const cleanup = () => {
      setIsDraggingJob(false);
      window.removeEventListener('dragend', cleanup);
    };
    window.addEventListener('dragend', cleanup);
  };

  const parseDraggedJobIds = (e: DragEvent<HTMLElement>): string[] => {
    const raw = e.dataTransfer.getData('application/x-paochi-jobs');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as { jobIds?: string[] };
      return Array.isArray(parsed.jobIds) ? parsed.jobIds : [];
    } catch {
      return [];
    }
  };

  const addJobsToQueue = (jobIds: string[]) => {
    setQueuedJobIds((prev) => Array.from(new Set([...prev, ...jobIds])));
  };

  const handleDirectApply = (jobId: string) => {
    setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, applied: true } : j)));
    setLibraryPageJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, applied: true } : j)));
    setRecommendedJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, applied: true } : j)));
  };

  const runBatchApply = (targetIds: string[]) => {
    if (targetIds.length === 0) return;
    addJobsToQueue(targetIds);
    setBatchProgress({ sending: true, done: 0, total: targetIds.length });
    targetIds.forEach((id, index) => {
      window.setTimeout(() => {
        setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, applied: true } : j)));
        setBatchProgress({
          sending: index + 1 < targetIds.length,
          done: index + 1,
          total: targetIds.length,
        });
      }, (index + 1) * Math.min(600, settings.delivery.batchIntervalMs / 4));
    });
    setSelectedJobIds([]);
  };

  const handleBatchDislike = async (reason?: string) => {
    if (!authUser) {
      setAuthModalOpen(true);
      return;
    }
    const targetIds = selectedJobIds;
    if (reason) {
      try {
        const res = await sdkClient.dislikeRecommendations({
          jobIds: targetIds.length > 0 ? targetIds : activeJob ? [activeJob.id] : [],
          reason,
        });
        if (res.rewritten) {
          setPreferenceText(res.preference.promptText);
        }
        await loadRecommendationsAndCruise();
      } catch {
        // Ignore offline
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-dislike`,
          role: 'assistant',
          content: `已记录负反馈（${reason}），后续巡航将自动降权同类岗位。`,
          timestamp: new Date().toISOString(),
        },
      ]);
      setSelectedJobIds([]);
      return;
    }
    if (targetIds.length > 0) {
      try {
        await sdkClient.dislikeRecommendations({ jobIds: targetIds, reason: '不感兴趣' });
        await loadRecommendationsAndCruise();
      } catch {
        // Ignore offline
      }
    }
    setRecommendedJobs((prev) => prev.filter((j) => !targetIds.includes(j.id)));
    setSelectedJobIds([]);
  };

  const analyzeJobsInAgent = (jobIds: string[]) => {
    const targetJobs = allKnownJobs.filter((j) => jobIds.includes(j.id));
    if (targetJobs.length === 0) return;
    setDockView('chat');
    setDockSnap('expanded');

    const summaryText =
      targetJobs.length === 1
        ? `【${targetJobs[0].company} · ${targetJobs[0].title}】\n匹配度 ${targetJobs[0].matchScore}% | ${targetJobs[0].salary}\n核心要点：${targetJobs[0].jdSummary}`
        : targetJobs
            .map((j, i) => `${i + 1}. ${j.company} · ${j.title}（${j.matchScore}% / ${j.salary}）`)
            .join('\n');

    setMessages((prev) => [
      ...prev,
      {
        id: `${Date.now()}-user`,
        role: 'user',
        content: targetJobs.length === 1 ? '解析岗位' : `对比 ${targetJobs.length} 个岗位`,
        attachedJobs: targetJobs,
        timestamp: new Date().toISOString(),
      },
      {
        id: `${Date.now()}-ai`,
        role: 'assistant',
        content: summaryText,
        timestamp: new Date().toISOString(),
      },
    ]);
  };

  const handleSendAgentMessage = async (text: string) => {
    if (!authUser) {
      setAuthModalOpen(true);
      return;
    }
    const runtimeType = settings.ai.activeRuntime;
    const config = runtimeType === 'codex' ? settings.ai.codexConfig : undefined;
    const optimisticId = `local-${Date.now()}`;
    setIsGenerating(true);
    setMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        runtimeType,
        modelLabel: config?.modelSlug,
        role: 'user',
        content: text,
        timestamp: new Date().toISOString(),
      },
    ]);

    try {
      await sdkClient.sendMessage({ text, runtimeType, modelSlug: config?.modelSlug, reasoningEffort: config?.reasoningEffort });
      const state = await sdkClient.getState();
      applyServerState(state);
    } catch (error) {
      if (runtimeType === 'codex') {
        const state = await sdkClient.getState().catch(() => null);
        if (state) applyServerState(state);
        if (!state) setMessages(prev => prev.filter(message => message.id !== optimisticId));
        window.alert(error instanceof Error ? error.message : 'Codex 运行失败');
        return false;
      }
      const contextJob = activeJob ? [activeJob] : [];
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: 'assistant',
          runtimeType: settings.ai.activeRuntime,
          modelLabel:
            settings.ai.activeRuntime === 'codex'
              ? settings.ai.codexConfig.modelSlug
              : settings.ai.modelConfig?.model ?? 'gpt-4o-mini',
          content:
            contextJob.length > 0
              ? `已结合「${contextJob[0].company} · ${contextJob[0].title}」同步策略：已调整匹配权重，并优先突出 ${contextJob[0].tags.slice(0, 2).join(' / ')} 实战产出。`
              : `已收到：${text}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsGenerating(false);
    }
  };

  const refreshServerState = async () => {
    try {
      const state = await sdkClient.getState();
      setSelectedJobIds([]);
      setQueuedJobIds([]);
      applyServerState(state);
    } catch {
      // Backend offline in standalone preview mode
    }
  };

  const handleLogin = async (input: AuthCredentialsInput) => {
    const res = await sdkClient.login(input);
    setAuthUser(res.user);
    await refreshServerState();
  };

  const handleRegister = async (input: AuthCredentialsInput) => {
    const res = await sdkClient.register(input);
    setAuthUser(res.user);
    await refreshServerState();
  };

  const handleLogout = async () => {
    try {
      await sdkClient.logout();
    } finally {
      setAuthUser(null);
      await refreshServerState();
    }
  };

  const handleOpenSettingsSection = (section: AccountMenuTarget) => {
    if (section === 'resumes') {
      if (!authUser) {
        setAuthModalOpen(true);
        return;
      }
      setResumeLibraryOpen(true);
      return;
    }
    setSettingsTab(section);
    setSettings((prev) => ({
      ...prev,
      activeSection: section === 'memory' ? prev.activeSection : section,
      open: true,
    }));
  };

  const handleUploadResumeFile = async (file: File, announceInChat = false) => {
    if (!authUser) {
      setAuthModalOpen(true);
      return;
    }
    setUploadingResume(true);
    try {
      const saved = await sdkClient.uploadResumeFile(file);
      const updatedList = await sdkClient.listResumes();
      setResumeLibrary(updatedList);
      setResumeText(saved.content);
      setSettings((prev) => ({
        ...prev,
        delivery: { ...prev.delivery, defaultResumeName: saved.fileName },
      }));
      if (announceInChat) {
        setDockView('chat');
        setDockSnap('expanded');
        setMessages((prev) => [
          ...prev,
          {
            id: `${Date.now()}-pdf-u`,
            role: 'user',
            content: `已上传简历：${saved.fileName}`,
            timestamp: new Date().toISOString(),
          },
          {
            id: `${Date.now()}-pdf-a`,
            role: 'assistant',
            content: `已完成「${saved.fileName}」解析并设为当前主用简历（${saved.direction} · ${saved.score} 分）。\n核心简评：${saved.summary}${
              saved.fitRoles.length > 0 ? `\n适配方向：${saved.fitRoles.join(' · ')}` : ''
            }`,
            timestamp: new Date().toISOString(),
          },
        ]);
      }
    } finally {
      setUploadingResume(false);
    }
  };

  const handleSetPrimaryResume = async (id: string) => {
    const updated = await sdkClient.setPrimaryResume(id);
    setResumeLibrary(updated);
    if (updated[0]) {
      setResumeText(updated[0].content);
      setSettings((prev) => ({
        ...prev,
        delivery: { ...prev.delivery, defaultResumeName: updated[0]!.fileName },
      }));
    }
  };

  const handleReorderResumes = async (orderedIds: string[]) => {
    const updated = await sdkClient.reorderResumes(orderedIds);
    setResumeLibrary(updated);
    if (updated[0]) {
      setResumeText(updated[0].content);
      setSettings((prev) => ({
        ...prev,
        delivery: { ...prev.delivery, defaultResumeName: updated[0]!.fileName },
      }));
    }
  };

  const handleDeleteResume = async (id: string) => {
    const res = await sdkClient.deleteResume(id);
    setResumeLibrary(res.resumes);
    if (res.resumes[0]) {
      setResumeText(res.resumes[0].content);
      setSettings((prev) => ({
        ...prev,
        delivery: { ...prev.delivery, defaultResumeName: res.resumes[0]!.fileName },
      }));
    }
  };

  const handleSaveModel = async (config: ModelConfiguration) => {
    try {
      const res = await sdkClient.configureModel(config);
      setModelConfigured(res.modelConfigured);
    } catch {
      // Keep local config in offline mode
    }
  };

  const handleSaveMemory = async (input: { preferenceText: string; resumeText: string }) => {
    try {
      if (input.preferenceText.trim()) {
        const pref = await sdkClient.updatePreference({ promptText: input.preferenceText.trim() });
        setPreferenceText(pref.promptText);
      }
      if (input.resumeText.trim()) {
        const res = await sdkClient.updateResume({ content: input.resumeText.trim() });
        setResumeText(res.content);
      }
      if (authUser) {
        await sdkClient.triggerCruise('COLD_START').catch(() => {});
        await loadRecommendationsAndCruise();
      }
    } catch {
      setPreferenceText(input.preferenceText);
      setResumeText(input.resumeText);
    }
  };

  const handleFetchInterview = async (job: WebJobItem) => {
    const key = interviewKeyFor(job.company, job.title);
    if (!authUser) {
      setAuthModalOpen(true);
      return;
    }
    setFetchingInterviewKey(key);
    try {
      const result = await sdkClient.fetchInterviewCampaign({ company: job.company, jobTitle: job.title, runtimeType: settings.ai.activeRuntime, modelSlug: settings.ai.codexConfig.modelSlug, reasoningEffort: settings.ai.codexConfig.reasoningEffort });
      setInterviewCampaigns(prev => ({ ...prev, [key]: result.campaign }));
      setInterviewDiagnostics(prev => ({ ...prev, [key]: { fetchedOnce: true, sourceStats: result.sourceStats } }));
    } catch (error) {
      setInterviewDiagnostics(prev => ({ ...prev, [key]: { fetchedOnce: true, sourceStats: {}, error: error instanceof Error ? error.message : String(error) } }));
    } finally {
      setFetchingInterviewKey((prev) => (prev === key ? null : prev));
    }
  };

  useEffect(() => {
    if (!authUser) { setInterviewCampaigns({}); return; }
    void sdkClient.getInterviewBank().then(bank => { const next:Record<string,InterviewCampaign>={}; for (const c of bank.campaigns) next[interviewKeyFor(c.company,c.jobTitle)]=c; setInterviewCampaigns(next); }).catch(() => {});
  }, [sdkClient, authUser?.id]);

  const runningTask = tasks.find((t) => t.status === 'running');
  const dutySlots: DutySlot[] = useMemo(() => {
    if (tasks.length === 0) return EMPTY_DUTY_SLOTS;
    const counts = new Array<number>(EMPTY_DUTY_SLOTS.length).fill(0);
    for (const t of tasks) {
      if (!t.updatedAt) continue;
      const d = new Date(t.updatedAt);
      if (Number.isNaN(d.getTime())) continue;
      const slotIdx = Math.min(EMPTY_DUTY_SLOTS.length - 1, Math.floor(d.getHours() / 2));
      counts[slotIdx] += 1;
    }
    return EMPTY_DUTY_SLOTS.map((slot, idx) => {
      const count = counts[idx] ?? 0;
      const density = (count > 2 ? 3 : count) as 0 | 1 | 2 | 3;
      return density > 0 ? { ...slot, density, summary: `${slot.hourLabel} 执行 ${count} 项任务` } : slot;
    });
  }, [tasks]);

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: mistySkyTokens.canvasBg,
      }}
    >
      <header
        style={{
          height: `${mistySkyTokens.topBarHeightPx}px`,
          padding: '0 16px',
          borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
          backgroundColor: mistySkyTokens.canvasBg,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
          position: 'relative',
          zIndex: 45,
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            padding: '3px',
            borderRadius: '9999px',
            backgroundColor: '#E2E8F0',
            gap: '2px',
          }}
        >
          {(
            [
              { key: 'direct', label: '精选直投' },
              { key: 'library', label: '岗位库' },
              { key: 'interview', label: '面试库' },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setActiveTab(tab.key);
                  if (tab.key !== 'interview' && leftCollapsed) setLeftCollapsed(false);
                }}
                style={{
                  padding: '5px 14px',
                  borderRadius: '9999px',
                  border: 'none',
                  fontSize: '12px',
                  fontWeight: active ? 600 : 500,
                  backgroundColor: active ? '#FFFFFF' : 'transparent',
                  color: active ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_SECONDARY,
                  boxShadow: active ? '0 1px 3px rgba(51, 65, 85, 0.08)' : 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                }}
              >
                <span>{tab.label}</span>
                {tab.key === 'interview' && (
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '0 6px',
                      borderRadius: '9999px',
                      backgroundColor: active ? mistySkyTokens.pillBg : 'rgba(255, 255, 255, 0.72)',
                      color: active ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_SECONDARY,
                    }}
                  >
                    {allInterviewQuestions.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div style={{ position: 'relative' }}>
          <button
            type="button"
            onClick={() => {
              setPulsePopoverOpen((prev) => !prev);
              setAutopilotPopoverOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '5px 12px',
              borderRadius: '9999px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: mistySkyTokens.pillBg,
              color: mistySkyTokens.textPrimary,
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            <span
              style={{
                width: '7px',
                height: '7px',
                borderRadius: '9999px',
                backgroundColor: autopilot.enabled ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_MUTED,
              }}
            />
            <span>{autopilot.enabled ? (jobCount > 0 ? `巡航中 · 已入库 ${jobCount} 岗` : '巡航中 · 待命') : '巡航已暂停'}</span>
            <ChevronDown size={13} color={MISTY_SKY_TEXT_SECONDARY} />
          </button>

          {pulsePopoverOpen && (
            <div
              style={{
                position: 'absolute',
                top: '40px',
                left: '50%',
                transform: 'translateX(-50%)',
                width: '420px',
                maxHeight: '72vh',
                overflowY: 'auto',
                padding: '14px',
                borderRadius: '14px',
                backgroundColor: '#FFFFFF',
                border: `1px solid ${mistySkyTokens.dividerColor}`,
                boxShadow: '0 16px 40px rgba(51, 65, 85, 0.16)',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                zIndex: 55,
              }}
            >
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  backgroundColor: mistySkyTokens.canvasBg,
                  border: `1px solid ${mistySkyTokens.dividerColor}`,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '11px',
                    color: MISTY_SKY_TEXT_MUTED,
                    marginBottom: '6px',
                  }}
                >
                  <span>00:00</span>
                  <span style={{ color: MISTY_SKY_TEXT_SECONDARY, fontWeight: 500 }}>
                    {hoveredSlot ? hoveredSlot.summary : '24h 值班密度'}
                  </span>
                  <span>24:00</span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${dutySlots.length}, 1fr)`, gap: '4px' }}>
                  {dutySlots.map((slot) => {
                    const bg =
                      slot.density === 3
                        ? mistySkyTokens.accentColor
                        : slot.density === 2
                          ? '#93B4DC'
                          : slot.density === 1
                            ? '#CFE0F5'
                            : '#E2E8F0';
                    return (
                      <div
                        key={slot.hourLabel}
                        onMouseEnter={() => setHoveredSlot(slot)}
                        onMouseLeave={() => setHoveredSlot(null)}
                        style={{
                          height: '6px',
                          borderRadius: '9999px',
                          backgroundColor: bg,
                          cursor: 'pointer',
                        }}
                      />
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {tasks.map((task) => {
                  const isDone = task.status === 'done';
                  const dotColor = task.failed ? '#DC2626' : isDone
                    ? '#10B981'
                    : task.status === 'running' && !task.paused
                      ? mistySkyTokens.accentColor
                      : '#94A3B8';

                  return (
                    <div
                      key={task.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '8px',
                        backgroundColor: mistySkyTokens.canvasBg,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        fontSize: '12px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
                        <span
                          style={{
                            width: '6px',
                            height: '6px',
                            borderRadius: '9999px',
                            backgroundColor: dotColor,
                            flexShrink: 0,
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {task.title}
                        </span>
                      </div>

                      {task.status === 'running' && (
                        <button
                          type="button"
                          onClick={() =>
                            setTasks((prev) =>
                              prev.map((t) => (t.id === task.id ? { ...t, paused: !t.paused } : t)),
                            )
                          }
                          style={{
                            padding: '2px 8px',
                            borderRadius: '6px',
                            border: `1px solid ${mistySkyTokens.dividerColor}`,
                            backgroundColor: '#FFFFFF',
                            fontSize: '11px',
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          {task.paused ? '继续' : '暂停'}
                        </button>
                      )}

                      {task.status === 'queued' && (
                        <span
                          style={{
                            padding: '2px 7px',
                            borderRadius: '9999px',
                            backgroundColor: '#F1F5F9',
                            color: MISTY_SKY_TEXT_MUTED,
                            fontSize: '11px',
                            flexShrink: 0,
                          }}
                        >
                          {task.statusLabel}
                        </span>
                      )}

                      {isDone && (
                        <span
                          style={{
                            padding: '2px 7px',
                            borderRadius: '9999px',
                            backgroundColor: task.failed ? '#FEF2F2' : MISTY_SKY_SUCCESS_BG,
                            color: task.failed ? '#B91C1C' : MISTY_SKY_SUCCESS_TEXT,
                            fontSize: '11px',
                            flexShrink: 0,
                          }}
                        >
                          {task.failed ? '失败 ' : ''}{task.statusLabel}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', position: 'relative' }}>
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              onClick={() => {
                setAutopilotPopoverOpen((prev) => !prev);
                setPulsePopoverOpen(false);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '5px 12px',
                borderRadius: '9999px',
                border: `1px solid ${mistySkyTokens.dividerColor}`,
                backgroundColor: '#FFFFFF',
                color: mistySkyTokens.textPrimary,
                fontSize: '12px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              <span
                style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '9999px',
                  backgroundColor: autopilot.enabled ? '#10B981' : MISTY_SKY_TEXT_MUTED,
                }}
              />
              <span>自动巡航: {autopilot.enabled ? '开' : '关'}</span>
            </button>

            {autopilotPopoverOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: '40px',
                  right: 0,
                  width: '240px',
                  padding: '12px',
                  borderRadius: '12px',
                  backgroundColor: '#FFFFFF',
                  border: `1px solid ${mistySkyTokens.dividerColor}`,
                  boxShadow: '0 12px 32px rgba(51, 65, 85, 0.14)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  zIndex: 55,
                  fontSize: '12px',
                }}
              >
                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 600 }}>
                  <span>7×24 自动巡航</span>
                  <input
                    type="checkbox"
                    checked={autopilot.enabled}
                    onChange={(e) => {
                      const nextEnabled = e.target.checked;
                      setAutopilot((p) => ({ ...p, enabled: nextEnabled, scheduledSearch: nextEnabled }));
                      if (authUser) void sdkClient.updateCruiseSettings({ enabled: nextEnabled, scheduledSearch: nextEnabled }).catch(() => {});
                    }}
                    style={{ accentColor: mistySkyTokens.accentColor }}
                  />
                </label>
                <div style={{ height: '1px', backgroundColor: mistySkyTokens.dividerColor }} />
                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>启用夜间静默 (23:00–07:00)</span>
                  <input
                    type="checkbox"
                    checked={quietModeEnabled}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setQuietModeEnabled(checked);
                      if (authUser) void sdkClient.updateCruiseSettings({ quietModeEnabled: checked }).catch(() => {});
                    }}
                    style={{ accentColor: mistySkyTokens.accentColor }}
                  />
                </label>
              </div>
            )}
          </div>

          <button
            type="button"
            onDragOver={(e) => {
              e.preventDefault();
              setBasketDropActive(true);
            }}
            onDragLeave={() => setBasketDropActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setBasketDropActive(false);
              const ids = parseDraggedJobIds(e);
              if (ids.length > 0) addJobsToQueue(ids);
            }}
            onClick={() => {
              if (queuedJobIds.length > 0) setSelectedJobIds(queuedJobIds);
            }}
            className={basketDropActive ? 'ms-drop-active' : ''}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '5px 12px',
              borderRadius: '9999px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: mistySkyTokens.pillBg,
              color: mistySkyTokens.accentColor,
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            <Inbox size={14} />
            <span>
              投递篮 {queuedJobIds.length}
              {batchProgress.sending ? ` (${batchProgress.done}/${batchProgress.total})` : ''}
            </span>
          </button>
        </div>
      </header>

      <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
        {activeTab !== 'interview' && (
        <aside
          style={{
            width: leftCollapsed ? '0px' : `${mistySkyTokens.leftPaneWidthPx}px`,
            flexShrink: 0,
            backgroundColor: mistySkyTokens.leftPaneBg,
            borderRight: leftCollapsed ? 'none' : `1px solid ${mistySkyTokens.dividerColor}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            transition: `width 200ms ${MISTY_SKY_EASING}`,
          }}
        >
          {!leftCollapsed && (
            <>
              <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                {activeTab === 'direct' ? (
                  <DirectApplyFeed
                    jobs={recommendedJobs}
                    activeJobId={activeJob?.id ?? null}
                    selectedJobIds={selectedJobIds}
                    onSelectJob={setActiveJobId}
                    onToggleCheck={handleToggleCheck}
                    onQuickApply={handleDirectApply}
                    onDragStartJob={handleDragStartJob}
                  />
                ) : (
                  <JobLibraryPanel
                    jobs={libraryPageJobs}
                    query={libraryQuery}
                    onQueryChange={(q) => {
                      setLibraryQuery(q);
                      setLibraryPage(1);
                    }}
                    statusFilter={libraryStatusFilter}
                    onStatusFilterChange={(st) => {
                      setLibraryStatusFilter(st);
                      setLibraryPage(1);
                    }}
                    page={libraryPage}
                    totalPages={Math.max(1, Math.ceil(libraryTotal / 20))}
                    openCount={libraryOpenCount}
                    closedCount={libraryClosedCount}
                    onPageChange={setLibraryPage}
                    onSelectAllPage={() => setSelectedJobIds(libraryPageJobs.map((j) => j.id))}
                    activeJobId={activeJob?.id ?? null}
                    selectedJobIds={selectedJobIds}
                    onSelectJob={setActiveJobId}
                    onToggleCheck={handleToggleCheck}
                    onDragStartJob={handleDragStartJob}
                  />
                )}
              </div>

              <AccountCard
                user={authUser}
                collapsed={false}
                onOpenAuth={() => setAuthModalOpen(true)}
                onOpenSettings={handleOpenSettingsSection}
                onLogout={handleLogout}
              />
            </>
          )}
        </aside>
        )}

        {activeTab !== 'interview' && leftCollapsed && (
          <AccountCard
            user={authUser}
            collapsed={true}
            onOpenAuth={() => setAuthModalOpen(true)}
            onOpenSettings={handleOpenSettingsSection}
            onLogout={handleLogout}
          />
        )}

        {activeTab !== 'interview' && (
        <button
          type="button"
          aria-label="折叠侧栏"
          onClick={() => setLeftCollapsed((prev) => !prev)}
          style={{
            position: 'absolute',
            top: '50%',
            left: leftCollapsed ? '0px' : `${mistySkyTokens.leftPaneWidthPx - 9}px`,
            transform: 'translateY(-50%)',
            zIndex: 40,
            width: '18px',
            height: '40px',
            padding: 0,
            borderRadius: leftCollapsed ? '0 8px 8px 0' : '8px',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            borderLeft: leftCollapsed ? 'none' : `1px solid ${mistySkyTokens.dividerColor}`,
            backgroundColor: '#FFFFFF',
            color: MISTY_SKY_TEXT_SECONDARY,
            boxShadow: '0 2px 8px rgba(51, 65, 85, 0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            transition: `left 200ms ${MISTY_SKY_EASING}, border-radius 200ms ${MISTY_SKY_EASING}`,
          }}
        >
          {leftCollapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
        </button>
        )}

        <main
          onDragOver={(e) => {
            e.preventDefault();
            setDetailDropActive(true);
          }}
          onDragLeave={() => setDetailDropActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDetailDropActive(false);
            const ids = parseDraggedJobIds(e);
            if (ids[0]) setActiveJobId(ids[0]);
          }}
          className={detailDropActive ? 'ms-drop-active' : ''}
          style={{
            flex: 1,
            position: 'relative',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: mistySkyTokens.detailPaneBg,
          }}
        >
          {taskBarVisible && runningTask && (
            <div
              style={{
                height: '32px',
                padding: '0 20px',
                borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
                backgroundColor: mistySkyTokens.canvasBg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '12px',
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => setPulsePopoverOpen(true)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '7px',
                  color: MISTY_SKY_TEXT_SECONDARY,
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                <span
                  style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '9999px',
                    backgroundColor: mistySkyTokens.accentColor,
                  }}
                />
                <span>{runningTask.title}</span>
              </button>

              <button
                type="button"
                onClick={() => setTaskBarVisible(false)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  fontSize: '11px',
                  color: MISTY_SKY_TEXT_MUTED,
                  cursor: 'pointer',
                }}
              >
                收起
              </button>
            </div>
          )}

          <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
            {activeTab === 'interview' ? (
              <InterviewBankPanel
                questions={allInterviewQuestions}
                bottomPaddingPx={dockSnap === 'collapsed' ? 140 : dockSnap === 'maximized' ? 96 : dockHeightPx + 48}
                onUpdateMastery={handleUpdateInterviewMastery}
              />
            ) : (
              <>
                <JobDetailPane
                  job={activeJob}
                  inQueue={activeJob ? queuedJobIds.includes(activeJob.id) : false}
                  bottomPaddingPx={dockSnap === 'collapsed' ? 140 : dockSnap === 'maximized' ? 96 : dockHeightPx + 48}
                  showEmptyResumeUpload={Boolean(authUser) && resumeLibrary.length === 0 && !resumeText.trim()}
                  uploadingResume={uploadingResume}
                  interviewCampaign={
                    activeJob ? resolveInterviewCampaign(interviewCampaigns, activeJob.company, activeJob.title) : null
                  }
                  fetchingInterview={
                    activeJob ? fetchingInterviewKey === interviewKeyFor(activeJob.company, activeJob.title) : false
                  }
                  interviewDiagnostics={activeJob ? interviewDiagnostics[interviewKeyFor(activeJob.company, activeJob.title)] : undefined}
                  onFetchInterview={(job) => void handleFetchInterview(job)}
                  onUpdateInterviewMastery={handleUpdateInterviewMastery}
                  onUploadResumeFile={(file) => void handleUploadResumeFile(file, true)}
                  onAddToQueue={(id) =>
                    setQueuedJobIds((prev) =>
                      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
                    )
                  }
                  onDirectApply={handleDirectApply}
                />

                <BatchQueueDock
                  selectedCount={selectedJobIds.length}
                  defaultResumeName={settings.delivery.defaultResumeName}
                  placement={dockSnap === 'collapsed' ? 'bottom' : 'top'}
                  onBatchApply={() => runBatchApply(selectedJobIds)}
                  onAgentScreen={() => analyzeJobsInAgent(selectedJobIds)}
                  onDislike={handleBatchDislike}
                  onArchive={() => {
                    setJobs((prev) =>
                      prev.map((j) => (selectedJobIds.includes(j.id) ? { ...j, archived: true } : j)),
                    );
                    setSelectedJobIds([]);
                  }}
                  onClear={() => setSelectedJobIds([])}
                />
              </>
            )}
          </div>

          <AgentFloatingDrawer
            snap={dockSnap}
            activeView={dockView}
            heightPx={dockHeightPx}
            isDraggingJob={isDraggingJob}
            isDraggingPdf={isDraggingPdf}
            isGenerating={isGenerating}
            messages={messages}
            tasks={tasks}
            dutySlots={dutySlots}
            activeRuntime={settings.ai.activeRuntime}
            paochiModelName={settings.ai.modelConfig?.model ?? 'gpt-4o-mini'}
            codexModelSlug={settings.ai.codexConfig.modelSlug}
            codexModels={codexCatalog.models}
            onSelectRuntime={handleSelectRuntime}
            onSelectCodexModel={handleSelectCodexModel}
            onOpenAiSettings={() => {
              setSettingsTab('ai');
              setSettings((prev) => ({ ...prev, activeSection: 'ai', open: true }));
            }}
            onSnapChange={setDockSnap}
            onViewChange={setDockView}
            onHeightChange={setDockHeightPx}
            onSendMessage={handleSendAgentMessage}
            onRequireAuth={() => {
              if (!authUser) setAuthModalOpen(true);
            }}
            onDropJobs={analyzeJobsInAgent}
            onDropPdfFile={(file) => {
              pdfDragDepthRef.current = 0;
              setIsDraggingPdf(false);
              void handleUploadResumeFile(file, true);
            }}
            onSelectJob={setActiveJobId}
            onToggleTaskPause={(taskId) =>
              setTasks((prev) =>
                prev.map((t) => (t.id === taskId ? { ...t, paused: !t.paused } : t)),
              )
            }
            onPrioritizeTask={(taskId) =>
              setTasks((prev) => {
                const target = prev.find((t) => t.id === taskId);
                if (!target) return prev;
                return [
                  { ...target, status: 'running', statusLabel: '进行中' },
                  ...prev.filter((t) => t.id !== taskId),
                ];
              })
            }
          />
        </main>
      </div>

      {isDraggingPdf && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(15, 23, 42, 0.18)',
            backdropFilter: 'blur(5px)',
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              padding: '10px 20px',
              borderRadius: '9999px',
              backgroundColor: 'rgba(255, 255, 255, 0.94)',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)',
              fontSize: '13px',
              fontWeight: 500,
              color: mistySkyTokens.textPrimary,
            }}
          >
            ↓ 请将 PDF 简历拖入下方高亮的对话框
          </div>
        </div>
      )}

      <ResumeLibraryModal
        open={resumeLibraryOpen}
        resumes={resumeLibrary}
        uploading={uploadingResume}
        onUploadFile={(file) => handleUploadResumeFile(file, false)}
        onSetPrimary={handleSetPrimaryResume}
        onReorder={handleReorderResumes}
        onDelete={handleDeleteResume}
        onCompare={(ids) => sdkClient.compareResumes(ids)}
        onClose={() => setResumeLibraryOpen(false)}
      />

      <SettingsModal
        settings={settings}
        initialTab={settingsTab}
        preferenceText={preferenceText}
        resumeText={resumeText}
        modelConfigured={modelConfigured}
        codexCatalog={codexCatalog}
        refreshingCodex={refreshingCodex}
        onChange={setSettings}
        onSaveModel={handleSaveModel}
        onApplyCodexConfig={handleApplyCodexConfig}
        onRefreshCodexModels={() => handleRefreshCodexModels(true)}
        onSaveMemory={handleSaveMemory}
        onClose={() => setSettings((prev) => ({ ...prev, open: false }))}
      />

      <AuthModal
        open={authModalOpen}
        onLogin={handleLogin}
        onRegister={handleRegister}
        onClose={() => setAuthModalOpen(false)}
      />
    </div>
  );
}
