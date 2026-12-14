import { useEffect, useRef, useState, type DragEvent, type UIEvent } from 'react';
import { Upload, X } from 'lucide-react';
import type { ResumeCompareOutput, ResumeLibraryItem } from '@paochi/contracts';
import { PdfPaperViewer } from '../components/PdfPaperViewer.tsx';
import {
  mistySkyTokens,
  MISTY_SKY_TEXT_MUTED,
  MISTY_SKY_TEXT_SECONDARY,
} from '../theme/misty-sky.ts';

interface ResumeLibraryModalProps {
  open: boolean;
  resumes: ResumeLibraryItem[];
  uploading: boolean;
  onUploadFile: (file: File) => Promise<void>;
  onSetPrimary: (id: string) => Promise<void>;
  onReorder: (orderedIds: string[]) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onCompare?: (ids: [string, string]) => Promise<ResumeCompareOutput>;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ResumeLibraryModal({
  open,
  resumes,
  uploading,
  onUploadFile,
  onSetPrimary,
  onReorder,
  onDelete,
  onClose,
}: ResumeLibraryModalProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [briefExpanded, setBriefExpanded] = useState(true);
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [highlightDiff, setHighlightDiff] = useState(false);
  const [syncScroll, setSyncScroll] = useState(true);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevIdsRef = useRef<string[]>([]);
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingScrollRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const prevIds = prevIdsRef.current;
    const newlyAdded = resumes.find((r) => !prevIds.includes(r.id));
    prevIdsRef.current = resumes.map((r) => r.id);

    if (newlyAdded && prevIds.length > 0) {
      setActiveId(newlyAdded.id);
      return;
    }
    if (!activeId || !resumes.some((r) => r.id === activeId)) {
      setActiveId(resumes[0]?.id ?? null);
    }
  }, [open, resumes, activeId]);

  useEffect(() => {
    if (!compareMode) return;
    setCompareIds((prev) => {
      const valid = prev.filter((id) => resumes.some((r) => r.id === id));
      if (valid.length === prev.length) return prev;
      return valid;
    });
  }, [compareMode, resumes]);

  const handleSyncedScroll = (source: 'left' | 'right') => (e: UIEvent<HTMLDivElement>) => {
    if (!syncScroll || syncingScrollRef.current) return;
    const from = e.currentTarget;
    const target = source === 'left' ? rightScrollRef.current : leftScrollRef.current;
    if (!target) return;
    const maxFrom = from.scrollHeight - from.clientHeight;
    const maxTarget = target.scrollHeight - target.clientHeight;
    if (maxFrom <= 0 || maxTarget <= 0) return;
    syncingScrollRef.current = true;
    target.scrollTop = (from.scrollTop / maxFrom) * maxTarget;
    requestAnimationFrame(() => {
      syncingScrollRef.current = false;
    });
  };

  if (!open) return null;

  const activeResume = resumes.find((r) => r.id === activeId) ?? resumes[0] ?? null;

  const handleFileChange = async (file?: File | null) => {
    if (!file) return;
    await onUploadFile(file);
  };

  const handleCardClick = (id: string) => {
    if (compareMode) {
      setCompareIds((prev) => {
        if (prev.includes(id)) return prev.filter((item) => item !== id);
        if (prev.length >= 2) return [prev[1]!, id];
        return [...prev, id];
      });
      return;
    }
    setActiveId(id);
    setConfirmDeleteId(null);
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>, id: string) => {
    if (compareMode) return;
    setDraggingId(id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
  };

  const handleDropOnCard = async (e: DragEvent<HTMLDivElement>, targetId: string) => {
    e.preventDefault();
    const sourceId = draggingId || e.dataTransfer.getData('text/plain');
    setDraggingId(null);
    setDragOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const ids = resumes.map((r) => r.id);
    const fromIdx = ids.indexOf(sourceId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...ids];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved!);
    await onReorder(next);
  };

  return (
    <div
      role="dialog"
      aria-label="简历库"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        backgroundColor: 'rgba(15, 23, 42, 0.28)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: compareMode ? 'min(1280px, 96vw)' : 'min(1060px, 94vw)',
          height: 'min(780px, 90vh)',
          backgroundColor: '#FFFFFF',
          borderRadius: '18px',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          boxShadow: '0 24px 64px rgba(15, 23, 42, 0.16)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          transition: 'width 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {/* Top bar */}
        <div
          style={{
            height: '56px',
            padding: '0 20px',
            borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '15px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
              简历库
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                void handleFileChange(file);
                e.target.value = '';
              }}
            />
            {resumes.length > 0 && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 14px',
                  borderRadius: '9999px',
                  border: 'none',
                  backgroundColor: mistySkyTokens.accentColor,
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 500,
                  cursor: uploading ? 'wait' : 'pointer',
                }}
              >
                <Upload size={13} />
                {uploading ? '解析中...' : '上传 PDF'}
              </button>
            )}
            <button
              type="button"
              aria-label="关闭简历库"
              onClick={onClose}
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: 'transparent',
                color: MISTY_SKY_TEXT_MUTED,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Two-pane body */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
          {/* Left rail */}
          <div
            style={{
              width: '280px',
              flexShrink: 0,
              backgroundColor: mistySkyTokens.leftPaneBg,
              borderRight: `1px solid ${mistySkyTokens.dividerColor}`,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              {resumes.length === 0 ? (
                <div
                  style={{
                    marginTop: '36px',
                    textAlign: 'center',
                    fontSize: '12px',
                    color: MISTY_SKY_TEXT_MUTED,
                  }}
                >
                  暂无简历
                </div>
              ) : (
                resumes.map((item, idx) => {
                  const isPrimary = idx === 0;
                  const isActive = !compareMode && activeResume?.id === item.id;
                  const compareIndex = compareIds.indexOf(item.id);
                  const isHovered = hoveredId === item.id;
                  const isConfirmingDelete = confirmDeleteId === item.id;
                  const isDragTarget = dragOverId === item.id && draggingId !== item.id;

                  return (
                    <div
                      key={item.id}
                      draggable={!compareMode}
                      onDragStart={(e) => handleDragStart(e, item.id)}
                      onDragOver={(e) => {
                        if (compareMode) return;
                        e.preventDefault();
                        setDragOverId(item.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverId === item.id) setDragOverId(null);
                      }}
                      onDrop={(e) => void handleDropOnCard(e, item.id)}
                      onDragEnd={() => {
                        setDraggingId(null);
                        setDragOverId(null);
                      }}
                      onMouseEnter={() => setHoveredId(item.id)}
                      onMouseMove={() => {
                        if (hoveredId !== item.id) setHoveredId(item.id);
                      }}
                      onMouseLeave={() => {
                        setHoveredId(null);
                        if (confirmDeleteId === item.id) setConfirmDeleteId(null);
                      }}
                      onClick={() => handleCardClick(item.id)}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '12px',
                        backgroundColor: isActive || compareIndex !== -1 ? '#FFFFFF' : 'transparent',
                        border: isDragTarget
                          ? `1.5px dashed ${mistySkyTokens.accentColor}`
                          : isActive || compareIndex !== -1
                            ? `1px solid ${mistySkyTokens.dividerColor}`
                            : '1px solid transparent',
                        boxShadow: isActive ? '0 4px 14px rgba(51, 65, 85, 0.06)' : 'none',
                        cursor: compareMode ? 'pointer' : 'grab',
                        transition: 'all 140ms ease',
                        opacity: draggingId === item.id ? 0.55 : 1,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
                          {isPrimary && (
                            <span
                              title="主用简历"
                              style={{
                                width: '6px',
                                height: '6px',
                                borderRadius: '9999px',
                                backgroundColor: '#10B981',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          <span
                            style={{
                              fontSize: '13px',
                              fontWeight: 600,
                              color: mistySkyTokens.textPrimary,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.fileName}
                          </span>
                        </div>

                        {compareMode && compareIndex !== -1 && (
                          <span
                            style={{
                              width: '18px',
                              height: '18px',
                              borderRadius: '9999px',
                              backgroundColor: mistySkyTokens.accentColor,
                              color: '#FFFFFF',
                              fontSize: '10px',
                              fontWeight: 600,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {compareIndex === 0 ? 'A' : 'B'}
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          marginTop: '8px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontSize: '12px',
                          color: MISTY_SKY_TEXT_MUTED,
                          minHeight: '20px',
                        }}
                      >
                        <span style={{ color: MISTY_SKY_TEXT_SECONDARY }}>{item.direction}</span>

                        {!compareMode && isConfirmingDelete ? (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(null);
                                void onDelete(item.id);
                              }}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                color: '#DC2626',
                                fontSize: '11px',
                                fontWeight: 600,
                                cursor: 'pointer',
                                padding: 0,
                              }}
                            >
                              确认移除
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(null);
                              }}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                color: MISTY_SKY_TEXT_MUTED,
                                fontSize: '11px',
                                cursor: 'pointer',
                                padding: 0,
                              }}
                            >
                              取消
                            </button>
                          </div>
                        ) : !compareMode && isHovered ? (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                            {!isPrimary && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onSetPrimary(item.id);
                                }}
                                style={{
                                  border: 'none',
                                  background: 'transparent',
                                  color: mistySkyTokens.accentColor,
                                  fontSize: '11px',
                                  fontWeight: 500,
                                  cursor: 'pointer',
                                  padding: 0,
                                }}
                              >
                                设为主用
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(item.id);
                              }}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                color: MISTY_SKY_TEXT_MUTED,
                                fontSize: '11px',
                                cursor: 'pointer',
                                padding: 0,
                              }}
                            >
                              移除
                            </button>
                          </div>
                        ) : (
                          <span>{item.score} 分</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Bottom compare toggle */}
            <div
              style={{
                padding: '12px 14px',
                borderTop: `1px solid ${mistySkyTokens.dividerColor}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: mistySkyTokens.leftPaneBg,
              }}
            >
              <div>
                <div style={{ fontSize: '12px', fontWeight: 500, color: mistySkyTokens.textPrimary }}>
                  对比两份
                </div>
                <div style={{ fontSize: '11px', color: MISTY_SKY_TEXT_MUTED }}>
                  并排预览两份原件
                </div>
              </div>
              <label style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  aria-label="对比两份"
                  checked={compareMode}
                  disabled={resumes.length < 2}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setCompareMode(checked);
                    if (checked && resumes.length >= 2) {
                      setCompareIds([resumes[0]!.id, resumes[1]!.id]);
                    } else if (!checked) {
                      setCompareIds([]);
                    }
                  }}
                  style={{ accentColor: mistySkyTokens.accentColor, width: '16px', height: '16px', cursor: 'pointer' }}
                />
              </label>
            </div>
          </div>

          {/* Right pane */}
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 0,
              backgroundColor: '#FFFFFF',
            }}
          >
            {compareMode ? (
              (() => {
                const resumeA = compareIds[0] ? resumes.find((r) => r.id === compareIds[0]) ?? null : null;
                const resumeB = compareIds[1] ? resumes.find((r) => r.id === compareIds[1]) ?? null : null;
                if (!resumeA || !resumeB) {
                  return (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: MISTY_SKY_TEXT_MUTED,
                        fontSize: '13px',
                        backgroundColor: mistySkyTokens.canvasBg,
                      }}
                    >
                      请在左侧选择 2 份简历并排预览（已选 {compareIds.length}/2）
                    </div>
                  );
                }

                return (
                  <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                    {/* Lightweight compare options bar */}
                    <div
                      style={{
                        height: '42px',
                        padding: '0 18px',
                        borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
                        backgroundColor: '#FFFFFF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        flexShrink: 0,
                        fontSize: '12px',
                      }}
                    >
                      <span style={{ color: MISTY_SKY_TEXT_SECONDARY }}>
                        并排对照 · 原件直览
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '16px' }}>
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            cursor: 'pointer',
                            color: mistySkyTokens.textPrimary,
                            userSelect: 'none',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={highlightDiff}
                            onChange={(e) => setHighlightDiff(e.target.checked)}
                            style={{ accentColor: mistySkyTokens.accentColor, cursor: 'pointer' }}
                          />
                          标出文字差异
                        </label>
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            cursor: 'pointer',
                            color: mistySkyTokens.textPrimary,
                            userSelect: 'none',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={syncScroll}
                            onChange={(e) => setSyncScroll(e.target.checked)}
                            style={{ accentColor: mistySkyTokens.accentColor, cursor: 'pointer' }}
                          />
                          同步滚动
                        </label>
                      </div>
                    </div>

                    {/* 50/50 side-by-side PDF paper preview */}
                    <div
                      data-testid="resume-compare-split"
                      style={{
                        flex: 1,
                        minHeight: 0,
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                      }}
                    >
                      {[
                        {
                          tag: 'A',
                          item: resumeA,
                          other: resumeB,
                          tint: 'blue' as const,
                          scrollRef: leftScrollRef,
                          side: 'left' as const,
                          hasRightBorder: true,
                        },
                        {
                          tag: 'B',
                          item: resumeB,
                          other: resumeA,
                          tint: 'emerald' as const,
                          scrollRef: rightScrollRef,
                          side: 'right' as const,
                          hasRightBorder: false,
                        },
                      ].map(({ tag, item, other, tint, scrollRef, side, hasRightBorder }) => (
                        <div
                          key={`${tag}-${item.id}`}
                          data-testid={`compare-pane-${tag}`}
                          style={{
                            minWidth: 0,
                            minHeight: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            borderRight: hasRightBorder
                              ? `1px solid ${mistySkyTokens.dividerColor}`
                              : 'none',
                          }}
                        >
                          <div
                            style={{
                              padding: '10px 14px',
                              borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
                              backgroundColor: '#FFFFFF',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              flexShrink: 0,
                            }}
                          >
                            <span
                              style={{
                                width: '18px',
                                height: '18px',
                                borderRadius: '9999px',
                                backgroundColor:
                                  tint === 'emerald' ? '#10B981' : mistySkyTokens.accentColor,
                                color: '#FFFFFF',
                                fontSize: '10px',
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              {tag}
                            </span>
                            <span
                              title={item.fileName}
                              style={{
                                fontSize: '12px',
                                fontWeight: 600,
                                color: mistySkyTokens.textPrimary,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {item.fileName}
                            </span>
                            <span
                              style={{
                                marginLeft: 'auto',
                                fontSize: '11px',
                                color: MISTY_SKY_TEXT_MUTED,
                                flexShrink: 0,
                              }}
                            >
                              {item.direction} · {item.score} 分
                            </span>
                          </div>

                          <PdfPaperViewer
                            url={
                              item.hasPdf
                                ? `/api/v1/resumes/${encodeURIComponent(item.id)}/pdf`
                                : null
                            }
                            fileName={item.fileName}
                            fallbackText={item.content}
                            compact
                            highlightDiff={highlightDiff}
                            compareText={other.content}
                            diffTint={tint}
                            scrollContainerRef={scrollRef}
                            onScrollContainer={handleSyncedScroll(side)}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()
            ) : activeResume ? (
              <>
                {/* Preview header & collapsible AI brief */}
                <div
                  style={{
                    padding: '14px 20px',
                    borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                      <span style={{ fontSize: '13px', fontWeight: 600, color: mistySkyTokens.textPrimary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {activeResume.fileName}
                      </span>
                      <span style={{ fontSize: '12px', color: MISTY_SKY_TEXT_MUTED }}>
                        {formatBytes(activeResume.fileSizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBriefExpanded((prev) => !prev)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: mistySkyTokens.accentColor,
                        fontSize: '12px',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      {briefExpanded ? '收起简评' : '展开简评'}
                    </button>
                  </div>

                  {briefExpanded && (
                    <div
                      style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        backgroundColor: mistySkyTokens.canvasBg,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        fontSize: '12px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', lineHeight: 1.55 }}>
                        <span
                          style={{
                            padding: '1px 7px',
                            borderRadius: '6px',
                            backgroundColor: mistySkyTokens.pillBg,
                            color: mistySkyTokens.accentColor,
                            fontWeight: 600,
                            fontSize: '11px',
                            flexShrink: 0,
                          }}
                        >
                          AI 简评
                        </span>
                        <span style={{ color: mistySkyTokens.textPrimary }}>{activeResume.summary}</span>
                      </div>
                      {(activeResume.fitRoles.length > 0 || activeResume.targetCompanies) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', color: MISTY_SKY_TEXT_SECONDARY }}>
                          {activeResume.fitRoles.length > 0 && (
                            <span>适配方向：{activeResume.fitRoles.join(' · ')}</span>
                          )}
                          {activeResume.targetCompanies && (
                            <span>建议投递：{activeResume.targetCompanies}</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Pure white selectable PDF paper viewer */}
                <PdfPaperViewer
                  url={
                    activeResume.hasPdf
                      ? `/api/v1/resumes/${encodeURIComponent(activeResume.id)}/pdf`
                      : null
                  }
                  fileName={activeResume.fileName}
                  fallbackText={activeResume.content}
                />
              </>
            ) : (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '12px',
                  color: MISTY_SKY_TEXT_MUTED,
                  fontSize: '13px',
                }}
              >
                <span>上传 PDF 简历后可在此预览原件并查看 AI 分析</span>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 18px',
                    borderRadius: '9999px',
                    border: 'none',
                    backgroundColor: mistySkyTokens.accentColor,
                    color: '#FFFFFF',
                    fontSize: '12px',
                    fontWeight: 500,
                    cursor: uploading ? 'wait' : 'pointer',
                  }}
                >
                  <Upload size={13} />
                  {uploading ? '解析中...' : '上传 PDF 文件'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
