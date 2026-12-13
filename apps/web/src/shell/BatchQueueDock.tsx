import { useEffect, useState } from 'react';
import { Archive, Send, Sparkles, ThumbsDown, X } from 'lucide-react';
import { mistySkyTokens, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

interface BatchQueueDockProps {
  selectedCount: number;
  defaultResumeName: string;
  placement?: 'bottom' | 'top';
  onBatchApply: () => void;
  onAgentScreen: () => void;
  onDislike: (reason?: string) => void;
  onArchive: () => void;
  onClear: () => void;
}

const DISLIKE_REASONS = ['薪资低', '外包', '方向不符'] as const;

export function BatchQueueDock({
  selectedCount,
  defaultResumeName,
  placement = 'bottom',
  onBatchApply,
  onAgentScreen,
  onDislike,
  onArchive,
  onClear,
}: BatchQueueDockProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reasonPromptCount, setReasonPromptCount] = useState<number | null>(null);

  useEffect(() => {
    if (reasonPromptCount === null) return;
    const timer = window.setTimeout(() => {
      setReasonPromptCount(null);
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [reasonPromptCount]);

  if (selectedCount < 1 && reasonPromptCount === null) return null;

  const isTop = placement === 'top';

  return (
    <div
      className="ms-dock-enter"
      style={{
        position: 'absolute',
        left: '50%',
        ...(isTop ? { top: '12px' } : { bottom: '76px' }),
        transform: 'translateX(-50%)',
        zIndex: 36,
        maxWidth: 'calc(100% - 24px)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '8px',
      }}
    >
      {reasonPromptCount !== null && (
        <div
          style={{
            padding: '7px 12px',
            borderRadius: '9999px',
            backgroundColor: '#FFFFFF',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            boxShadow: '0 8px 24px rgba(51, 65, 85, 0.12)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '12px',
          }}
        >
          <span style={{ color: MISTY_SKY_TEXT_SECONDARY }}>已剔除 {reasonPromptCount} 项</span>
          {DISLIKE_REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              onClick={() => {
                onDislike(reason);
                setReasonPromptCount(null);
              }}
              style={{
                padding: '3px 9px',
                borderRadius: '9999px',
                border: `1px solid ${mistySkyTokens.dividerColor}`,
                backgroundColor: mistySkyTokens.pillBg,
                color: mistySkyTokens.accentColor,
                fontSize: '11px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {reason}
            </button>
          ))}
        </div>
      )}

      {selectedCount >= 1 && confirmOpen && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: '12px',
            backgroundColor: '#FFFFFF',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            boxShadow: '0 10px 28px rgba(51, 65, 85, 0.14)',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            fontSize: '12px',
          }}
        >
          <span>
            {selectedCount} 项 · {defaultResumeName}
          </span>
          <button
            type="button"
            onClick={() => {
              setConfirmOpen(false);
              onBatchApply();
            }}
            style={{
              padding: '4px 10px',
              borderRadius: '9999px',
              border: 'none',
              backgroundColor: mistySkyTokens.accentColor,
              color: '#FFFFFF',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            确认
          </button>
          <button
            type="button"
            onClick={() => setConfirmOpen(false)}
            style={{
              padding: '4px 8px',
              borderRadius: '9999px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: MISTY_SKY_TEXT_SECONDARY,
              cursor: 'pointer',
            }}
          >
            取消
          </button>
        </div>
      )}

      {selectedCount >= 1 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            alignItems: 'center',
            gap: '8px',
            maxWidth: '100%',
            padding: '8px 12px',
            borderRadius: '12px',
            backgroundColor: 'rgba(255, 255, 255, 0.94)',
            backdropFilter: 'blur(12px)',
            border: `1px solid ${mistySkyTokens.accentColor}`,
            boxShadow: '0 8px 24px rgba(91, 130, 184, 0.14)',
          }}
        >
          <button
            type="button"
            onClick={() => setConfirmOpen((prev) => !prev)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '6px 12px',
              borderRadius: '8px',
              border: 'none',
              backgroundColor: mistySkyTokens.accentColor,
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: 500,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            <Send size={13} />
            批量直投 ({selectedCount})
          </button>

          <button
            type="button"
            onClick={onAgentScreen}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '6px 12px',
              borderRadius: '8px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: mistySkyTokens.pillBg,
              color: mistySkyTokens.accentColor,
              fontSize: '12px',
              fontWeight: 500,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            <Sparkles size={13} />
            Agent 初筛
          </button>

          <button
            type="button"
            onClick={() => {
              const count = selectedCount;
              setConfirmOpen(false);
              onDislike();
              setReasonPromptCount(count);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '6px 10px',
              borderRadius: '8px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: MISTY_SKY_TEXT_SECONDARY,
              fontSize: '12px',
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            <ThumbsDown size={13} />
            不感兴趣
          </button>

          <button
            type="button"
            onClick={onArchive}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '6px 10px',
              borderRadius: '8px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: MISTY_SKY_TEXT_SECONDARY,
              fontSize: '12px',
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            <Archive size={13} />
            归档
          </button>

          <button
            type="button"
            aria-label="清空选择"
            onClick={() => {
              setConfirmOpen(false);
              onClear();
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '26px',
              height: '26px',
              borderRadius: '8px',
              border: 'none',
              backgroundColor: 'transparent',
              color: MISTY_SKY_TEXT_SECONDARY,
              cursor: 'pointer',
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
