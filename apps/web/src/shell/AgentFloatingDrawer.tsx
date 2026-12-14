import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { ArrowUp, ChevronDown, ChevronRight, ChevronUp, Maximize2, Minimize2, Sparkles } from 'lucide-react';
import type { AgentDockSnap, AgentDockView } from '@paochi/contracts';
import type { AgentChatMessage, AutonomousTaskItem, DutySlot, WebJobItem } from '../data/workbench-data.ts';
import {
  mistySkyTokens,
  MISTY_SKY_EASING,
  MISTY_SKY_SUCCESS_BG,
  MISTY_SKY_SUCCESS_TEXT,
  MISTY_SKY_TEXT_MUTED,
  MISTY_SKY_TEXT_SECONDARY,
} from '../theme/misty-sky.ts';

interface AgentFloatingDrawerProps {
  snap: AgentDockSnap;
  activeView: AgentDockView;
  heightPx: number;
  isDraggingJob: boolean;
  isDraggingPdf?: boolean;
  isGenerating?: boolean;
  messages: AgentChatMessage[];
  tasks: AutonomousTaskItem[];
  dutySlots: DutySlot[];
  onSnapChange: (snap: AgentDockSnap) => void;
  onViewChange: (view: AgentDockView) => void;
  onHeightChange: (heightPx: number) => void;
  onSendMessage: (text: string) => void;
  onDropJobs: (jobIds: string[]) => void;
  onDropPdfFile?: (file: File) => void;
  onSelectJob: (jobId: string) => void;
  onToggleTaskPause: (taskId: string) => void;
  onPrioritizeTask: (taskId: string) => void;
  onRequireAuth?: () => void;
}

interface ConversationTurn {
  id: string;
  user?: AgentChatMessage;
  assistant?: AgentChatMessage;
}

export function AgentFloatingDrawer({
  snap,
  activeView,
  heightPx,
  isDraggingJob,
  isDraggingPdf = false,
  isGenerating = false,
  messages,
  tasks,
  dutySlots,
  onSnapChange,
  onViewChange,
  onHeightChange,
  onSendMessage,
  onDropJobs,
  onDropPdfFile,
  onSelectJob,
  onToggleTaskPause,
  onPrioritizeTask,
  onRequireAuth,
}: AgentFloatingDrawerProps) {
  const [input, setInput] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [expandedTurnIds, setExpandedTurnIds] = useState<string[]>([]);
  const [hoveredAnchorId, setHoveredAnchorId] = useState<string | null>(null);
  const [hoveredSlot, setHoveredSlot] = useState<DutySlot | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [phaseLabel, setPhaseLabel] = useState<'正在装配记忆...' | '正在推理决策...'>('正在装配记忆...');
  const hoverExpandTimerRef = useRef<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const turnRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!isGenerating) {
      setPhaseLabel('正在装配记忆...');
      return;
    }
    setPhaseLabel('正在装配记忆...');
    const timer = window.setTimeout(() => {
      setPhaseLabel('正在推理决策...');
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [isGenerating]);

  const turns = useMemo<ConversationTurn[]>(() => {
    const result: ConversationTurn[] = [];
    for (const msg of messages) {
      if (msg.role === 'user') {
        result.push({ id: msg.id, user: msg });
      } else {
        const last = result[result.length - 1];
        if (last && !last.assistant) {
          last.assistant = msg;
        } else {
          result.push({ id: msg.id, assistant: msg });
        }
      }
    }
    return result;
  }, [messages]);

  useEffect(() => {
    if (snap !== 'collapsed') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, snap]);

  useEffect(() => {
    return () => {
      if (hoverExpandTimerRef.current !== null) {
        window.clearTimeout(hoverExpandTimerRef.current);
      }
    };
  }, []);

  const clearHoverTimer = () => {
    if (hoverExpandTimerRef.current !== null) {
      window.clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
    if (!isDraggingPdf && snap === 'collapsed' && hoverExpandTimerRef.current === null) {
      hoverExpandTimerRef.current = window.setTimeout(() => {
        onViewChange('chat');
        onSnapChange('expanded');
        hoverExpandTimerRef.current = null;
      }, 200);
    }
  };

  const handleDragLeave = () => {
    setDropActive(false);
    clearHoverTimer();
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDropActive(false);
    clearHoverTimer();

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      const pdfFile = Array.from(files).find(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
      );
      if (pdfFile && onDropPdfFile) {
        onViewChange('chat');
        onSnapChange('expanded');
        onDropPdfFile(pdfFile);
        return;
      }
    }

    const raw = e.dataTransfer.getData('application/x-paochi-jobs');
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { jobIds?: string[] };
      if (Array.isArray(parsed.jobIds) && parsed.jobIds.length > 0) {
        onViewChange('chat');
        onSnapChange('expanded');
        onDropJobs(parsed.jobIds);
      }
    } catch {
      // Ignore malformed drag payload
    }
  };

  const startResizeTop = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const containerH =
      sectionRef.current?.parentElement?.clientHeight ?? Math.max(480, window.innerHeight - 80);
    const maximizeThreshold = containerH - 72;
    const collapseThreshold = 132;
    const startY = e.clientY;
    const startHeight =
      snap === 'maximized'
        ? containerH - 28
        : sectionRef.current?.clientHeight ?? heightPx;
    let currentSnap: AgentDockSnap = snap;
    let latestHeight = startHeight;

    setIsResizing(true);

    const onMove = (moveEvt: globalThis.MouseEvent) => {
      const delta = startY - moveEvt.clientY;
      const next = Math.min(containerH - 28, Math.max(96, startHeight + delta));
      latestHeight = next;

      if (next >= maximizeThreshold) {
        if (currentSnap !== 'maximized') {
          currentSnap = 'maximized';
          onSnapChange('maximized');
        }
        return;
      }

      if (next <= collapseThreshold) {
        if (currentSnap !== 'collapsed') {
          currentSnap = 'collapsed';
          onSnapChange('collapsed');
        }
        return;
      }

      if (currentSnap !== 'expanded') {
        currentSnap = 'expanded';
        onSnapChange('expanded');
      }
      onHeightChange(next);
    };

    const onUp = () => {
      setIsResizing(false);
      if (latestHeight <= collapseThreshold) {
        onHeightChange(340);
        onSnapChange('collapsed');
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (snap === 'collapsed') {
      onViewChange('chat');
      onSnapChange('expanded');
    }
    onSendMessage(trimmed);
    setInput('');
  };

  const toggleTurn = (turnId: string) => {
    setExpandedTurnIds((prev) =>
      prev.includes(turnId) ? prev.filter((id) => id !== turnId) : [...prev, turnId],
    );
  };

  const jumpToTurn = (turnId: string) => {
    setExpandedTurnIds((prev) => (prev.includes(turnId) ? prev : [...prev, turnId]));
    window.requestAnimationFrame(() => {
      turnRefs.current[turnId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  if (snap === 'collapsed') {
    return (
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: '16px',
          zIndex: 35,
          display: 'flex',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <div
          className={`${isDraggingJob || isDraggingPdf ? 'ms-fab-glow' : ''} ${dropActive ? 'ms-drop-active' : ''}`}
          style={{
            pointerEvents: 'auto',
            position: 'relative',
            zIndex: isDraggingPdf ? 65 : undefined,
            width: 'min(680px, calc(100% - 48px))',
            height: isDraggingPdf ? '68px' : '48px',
            padding: '0 12px 0 16px',
            borderRadius: '9999px',
            backgroundColor: 'rgba(255, 255, 255, 0.96)',
            backdropFilter: 'blur(16px)',
            border: isDraggingPdf
              ? `2px dashed ${mistySkyTokens.accentColor}`
              : `1px solid ${mistySkyTokens.dividerColor}`,
            boxShadow: isDraggingPdf
              ? '0 12px 36px rgba(91, 130, 184, 0.24)'
              : '0 8px 26px rgba(51, 65, 85, 0.1)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: isDraggingPdf ? 'center' : undefined,
            gap: '10px',
            transition: `all 200ms ${MISTY_SKY_EASING}`,
          }}
        >
          {isDraggingPdf ? (
            <span style={{ fontSize: '13px', fontWeight: 600, color: mistySkyTokens.accentColor }}>
              松手上传至简历库并开始 AI 解析
            </span>
          ) : (
            <>
          <span
            style={{
              width: '28px',
              height: '28px',
              borderRadius: '9999px',
              backgroundColor: mistySkyTokens.pillBg,
              color: mistySkyTokens.accentColor,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Sparkles size={14} />
          </span>

          <input
            type="text"
            value={input}
            onFocus={() => onRequireAuth?.()}
            onClick={() => onRequireAuth?.()}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmit();
            }}
            aria-label="Agent 对话输入"
            style={{
              flex: 1,
              border: 'none',
              outline: 'none',
              fontSize: '13px',
              background: 'transparent',
            }}
          />

          <button
            type="button"
            aria-label="展开对话"
            onClick={() => {
              onViewChange('chat');
              onSnapChange('expanded');
            }}
            style={{
              width: '28px',
              height: '28px',
              borderRadius: '9999px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: mistySkyTokens.canvasBg,
              color: MISTY_SKY_TEXT_SECONDARY,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <ChevronUp size={14} />
          </button>

          <button
            type="button"
            aria-label="发送"
            onClick={handleSubmit}
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '9999px',
              border: 'none',
              backgroundColor: mistySkyTokens.accentColor,
              color: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <ArrowUp size={15} />
          </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const isMaximized = snap === 'maximized';

  return (
    <>
      {isMaximized && (
        <div
          onClick={() => onSnapChange('expanded')}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 34,
            backgroundColor: 'rgba(245, 248, 250, 0.72)',
            backdropFilter: 'blur(3px)',
          }}
        />
      )}

      <section
        ref={sectionRef}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={dropActive ? 'ms-drop-active' : ''}
        style={{
          position: 'absolute',
          left: isMaximized ? '24px' : '16px',
          right: isMaximized ? '24px' : '16px',
          bottom: isMaximized ? '16px' : '12px',
          zIndex: 35,
          height: isMaximized ? 'calc(100% - 28px)' : `${heightPx}px`,
          borderRadius: '16px',
          backgroundColor: 'rgba(248, 250, 252, 0.96)',
          backdropFilter: 'blur(18px)',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          boxShadow: isMaximized
            ? '0 20px 56px rgba(51, 65, 85, 0.16)'
            : '0 -6px 28px rgba(51, 65, 85, 0.1)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          transition: isResizing
            ? 'none'
            : `height 200ms ${MISTY_SKY_EASING}, left 200ms ${MISTY_SKY_EASING}, right 200ms ${MISTY_SKY_EASING}`,
        }}
      >
        <div
          onMouseDown={startResizeTop}
          onDoubleClick={() => onSnapChange(isMaximized ? 'expanded' : 'maximized')}
          style={{
            height: '14px',
            cursor: 'ns-resize',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <span
            style={{
              width: '40px',
              height: '4px',
              borderRadius: '9999px',
              backgroundColor: '#CBD5E1',
            }}
          />
        </div>

        <div
          style={{
            height: '36px',
            padding: '0 16px 6px 16px',
            borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              padding: '2px',
              borderRadius: '9999px',
              backgroundColor: '#E2E8F0',
              gap: '2px',
            }}
          >
            {(
              [
                { key: 'chat', label: '对话' },
                { key: 'activity', label: '动态' },
              ] as const
            ).map((tab) => {
              const active = activeView === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onViewChange(tab.key)}
                  style={{
                    padding: '3px 12px',
                    borderRadius: '9999px',
                    border: 'none',
                    fontSize: '12px',
                    fontWeight: active ? 600 : 500,
                    backgroundColor: active ? '#FFFFFF' : 'transparent',
                    color: active ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_SECONDARY,
                    cursor: 'pointer',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={() => onSnapChange(isMaximized ? 'expanded' : 'maximized')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 10px',
                borderRadius: '8px',
                border: `1px solid ${mistySkyTokens.dividerColor}`,
                backgroundColor: '#FFFFFF',
                color: mistySkyTokens.textPrimary,
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              <span>{isMaximized ? '还原' : '拉顶'}</span>
            </button>

            <button
              type="button"
              aria-label="收起底仓"
              onClick={() => onSnapChange('collapsed')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 10px',
                borderRadius: '8px',
                border: `1px solid ${mistySkyTokens.dividerColor}`,
                backgroundColor: '#FFFFFF',
                color: MISTY_SKY_TEXT_SECONDARY,
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              <ChevronDown size={13} />
              <span>收起</span>
            </button>
          </div>
        </div>

        {activeView === 'activity' ? (
          <div style={{ flex: 1, overflowY: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                backgroundColor: '#FFFFFF',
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

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {tasks.map((task) => {
                const isDone = task.status === 'done';
                const dotColor = isDone
                  ? '#10B981'
                  : task.status === 'running' && !task.paused
                    ? mistySkyTokens.accentColor
                    : '#94A3B8';

                return (
                  <div
                    key={task.id}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      backgroundColor: '#FFFFFF',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 500 }}>
                        <span
                          style={{
                            width: '7px',
                            height: '7px',
                            borderRadius: '9999px',
                            backgroundColor: dotColor,
                            flexShrink: 0,
                          }}
                        />
                        <span>{task.title}</span>
                      </div>
                      <span style={{ fontSize: '11px', color: MISTY_SKY_TEXT_MUTED, paddingLeft: '15px' }}>
                        {task.paused ? '已暂停' : task.statusLabel}
                      </span>
                    </div>

                    {task.status === 'running' && (
                      <button
                        type="button"
                        onClick={() => onToggleTaskPause(task.id)}
                        style={{
                          padding: '4px 10px',
                          borderRadius: '8px',
                          border: `1px solid ${mistySkyTokens.dividerColor}`,
                          backgroundColor: mistySkyTokens.canvasBg,
                          fontSize: '12px',
                          color: MISTY_SKY_TEXT_SECONDARY,
                          cursor: 'pointer',
                        }}
                      >
                        {task.paused ? '继续' : '暂停'}
                      </button>
                    )}

                    {task.status === 'queued' && (
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: '9999px',
                          backgroundColor: '#F1F5F9',
                          color: MISTY_SKY_TEXT_MUTED,
                          fontSize: '11px',
                          fontWeight: 500,
                        }}
                      >
                        排队中
                      </span>
                    )}

                    {isDone && (
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: '9999px',
                          backgroundColor: MISTY_SKY_SUCCESS_BG,
                          color: MISTY_SKY_SUCCESS_TEXT,
                          fontSize: '11px',
                          fontWeight: 500,
                        }}
                      >
                        已完成
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
        <div style={{ flex: 1, position: 'relative', minHeight: 0, display: 'flex' }}>
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: isMaximized ? '24px 36px' : '14px 26px 14px 18px',
            }}
          >
            <div
              style={{
                maxWidth: isMaximized ? '780px' : '100%',
                margin: isMaximized ? '0 auto' : undefined,
                display: 'flex',
                flexDirection: 'column',
                gap: isMaximized ? '16px' : '12px',
              }}
            >
              {turns.map((turn, idx) => {
                const isRecent = idx >= turns.length - 2;
                const isExpanded = isRecent || expandedTurnIds.includes(turn.id);
                const summaryTitle = turn.user?.content ?? turn.assistant?.content ?? '';

                return (
                  <div
                    key={turn.id}
                    ref={(el) => {
                      turnRefs.current[turn.id] = el;
                    }}
                    style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                  >
                    {!isExpanded ? (
                      <button
                        type="button"
                        onClick={() => toggleTurn(turn.id)}
                        style={{
                          alignSelf: 'flex-start',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '5px 10px',
                          borderRadius: '9999px',
                          border: `1px solid ${mistySkyTokens.dividerColor}`,
                          backgroundColor: '#FFFFFF',
                          color: MISTY_SKY_TEXT_SECONDARY,
                          fontSize: '12px',
                          cursor: 'pointer',
                          maxWidth: '90%',
                        }}
                      >
                        <ChevronRight size={13} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {summaryTitle}
                        </span>
                      </button>
                    ) : (
                      <>
                        {!isRecent && (
                          <button
                            type="button"
                            onClick={() => toggleTurn(turn.id)}
                            style={{
                              alignSelf: 'flex-start',
                              border: 'none',
                              background: 'transparent',
                              padding: 0,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              fontSize: '11px',
                              color: MISTY_SKY_TEXT_MUTED,
                              cursor: 'pointer',
                            }}
                          >
                            <ChevronDown size={12} />
                            <span>折叠</span>
                          </button>
                        )}

                        {turn.user && (
                          <div
                            style={{
                              alignSelf: 'flex-end',
                              maxWidth: '82%',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px',
                            }}
                          >
                            {turn.user.attachedJobs && turn.user.attachedJobs.length > 0 && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', justifyContent: 'flex-end' }}>
                                {turn.user.attachedJobs.map((job: WebJobItem) => (
                                  <button
                                    key={job.id}
                                    type="button"
                                    onClick={() => onSelectJob(job.id)}
                                    style={{
                                      fontSize: '11px',
                                      padding: '3px 8px',
                                      borderRadius: '9999px',
                                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                                      backgroundColor: '#FFFFFF',
                                      color: mistySkyTokens.accentColor,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    {job.company} · {job.title}
                                  </button>
                                ))}
                              </div>
                            )}

                            <div
                              style={{
                                padding: '10px 14px',
                                borderRadius: '12px',
                                fontSize: '13px',
                                lineHeight: isMaximized ? 1.75 : 1.65,
                                whiteSpace: 'pre-line',
                                backgroundColor: mistySkyTokens.pillBg,
                                color: mistySkyTokens.textPrimary,
                              }}
                            >
                              {turn.user.content}
                            </div>
                          </div>
                        )}

                        {turn.assistant && (
                          <div
                            style={{
                              alignSelf: 'flex-start',
                              maxWidth: '86%',
                              padding: isMaximized ? '12px 16px' : '10px 14px',
                              borderRadius: '12px',
                              fontSize: '13px',
                              lineHeight: isMaximized ? 1.75 : 1.65,
                              whiteSpace: 'pre-line',
                              backgroundColor: '#FFFFFF',
                              color: mistySkyTokens.textPrimary,
                              border: `1px solid ${mistySkyTokens.dividerColor}`,
                            }}
                          >
                            {turn.assistant.content}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
              {isGenerating && (
                <div
                  role="status"
                  aria-label="思考状态"
                  style={{
                    alignSelf: 'flex-start',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '6px 2px',
                  }}
                >
                  <span
                    className="ms-phase-pulse-icon"
                    style={{
                      width: '26px',
                      height: '26px',
                      borderRadius: '9999px',
                      backgroundColor: mistySkyTokens.pillBg,
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      color: mistySkyTokens.accentColor,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Sparkles size={13} />
                  </span>
                  <span style={{ fontSize: '13px', color: MISTY_SKY_TEXT_SECONDARY, fontWeight: 500 }}>
                    {phaseLabel}
                  </span>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>
          </div>

          {turns.length > 1 && (
            <div
              aria-label="对话锚点轨"
              style={{
                width: '20px',
                padding: '12px 6px 12px 0',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                flexShrink: 0,
              }}
            >
              {turns.map((turn) => {
                const label = turn.user?.content ?? '对话节点';
                const activeHover = hoveredAnchorId === turn.id;
                return (
                  <div key={turn.id} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    {activeHover && (
                      <div
                        style={{
                          position: 'absolute',
                          right: '16px',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          backgroundColor: '#FFFFFF',
                          border: `1px solid ${mistySkyTokens.dividerColor}`,
                          boxShadow: '0 4px 12px rgba(51, 65, 85, 0.1)',
                          fontSize: '11px',
                          color: mistySkyTokens.textPrimary,
                          whiteSpace: 'nowrap',
                          maxWidth: '160px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          pointerEvents: 'none',
                        }}
                      >
                        {label}
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label={label}
                      onMouseEnter={() => setHoveredAnchorId(turn.id)}
                      onMouseLeave={() => setHoveredAnchorId(null)}
                      onClick={() => jumpToTurn(turn.id)}
                      style={{
                        width: activeHover ? '8px' : '6px',
                        height: activeHover ? '8px' : '6px',
                        padding: 0,
                        borderRadius: '9999px',
                        border: 'none',
                        backgroundColor: activeHover ? mistySkyTokens.accentColor : '#CBD5E1',
                        cursor: 'pointer',
                        transition: 'all 140ms ease',
                      }}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
        )}

        {activeView === 'chat' && (
        <div style={{ padding: '10px 16px 12px 16px', borderTop: `1px solid ${mistySkyTokens.dividerColor}` }}>
          <div
            style={{
              maxWidth: isMaximized ? '780px' : '100%',
              margin: isMaximized ? '0 auto' : undefined,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              padding: '6px 8px 6px 14px',
            }}
          >
            <input
              type="text"
              value={input}
              onFocus={() => onRequireAuth?.()}
              onClick={() => onRequireAuth?.()}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSubmit();
              }}
              aria-label="Agent 输入"
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                fontSize: '13px',
                background: 'transparent',
              }}
            />
            <button
              type="button"
              aria-label="发送"
              onClick={handleSubmit}
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '9999px',
                border: 'none',
                backgroundColor: mistySkyTokens.accentColor,
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <ArrowUp size={15} />
            </button>
          </div>
        </div>
        )}
      </section>
    </>
  );
}
