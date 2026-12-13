import type { DragEvent, MouseEvent } from 'react';
import { Check, Clock, Send } from 'lucide-react';
import type { WebJobItem } from '../data/workbench-data.ts';
import { mistySkyTokens, MISTY_SKY_TEXT_MUTED, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

interface JobListCardProps {
  job: WebJobItem;
  active: boolean;
  checked: boolean;
  multiSelectMode: boolean;
  showQuickApply?: boolean;
  onSelect: (jobId: string) => void;
  onToggleCheck: (jobId: string, shiftKey: boolean) => void;
  onQuickApply?: (jobId: string) => void;
  onDragStartJob: (e: DragEvent<HTMLDivElement>, jobId: string) => void;
}

export function JobListCard({
  job,
  active,
  checked,
  multiSelectMode,
  showQuickApply = false,
  onSelect,
  onToggleCheck,
  onQuickApply,
  onDragStartJob,
}: JobListCardProps) {
  const handleCheckboxClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onToggleCheck(job.id, e.shiftKey);
  };

  const handleCardClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.shiftKey) {
      onToggleCheck(job.id, true);
      return;
    }
    onSelect(job.id);
  };

  return (
    <div
      draggable
      onDragStart={(e) => onDragStartJob(e, job.id)}
      onClick={handleCardClick}
      className={`ms-job-card ${checked ? 'is-checked' : ''} ${multiSelectMode ? 'is-multi' : ''}`}
      style={{
        position: 'relative',
        padding: '12px 12px 12px 34px',
        borderRadius: '10px',
        backgroundColor: active ? mistySkyTokens.detailPaneBg : 'transparent',
        border: active ? `1px solid ${mistySkyTokens.dividerColor}` : '1px solid transparent',
        boxShadow: active ? '0 2px 8px rgba(51, 65, 85, 0.04)' : 'none',
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      <button
        type="button"
        aria-label={`选择 ${job.title}`}
        onClick={handleCheckboxClick}
        className="ms-card-checkbox"
        style={{
          position: 'absolute',
          left: '10px',
          top: '14px',
          width: '16px',
          height: '16px',
          borderRadius: '5px',
          border: `1.5px solid ${checked ? mistySkyTokens.accentColor : '#CBD5E1'}`,
          backgroundColor: checked ? mistySkyTokens.accentColor : '#FFFFFF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
          cursor: 'pointer',
        }}
      >
        {checked && <Check size={11} color="#FFFFFF" strokeWidth={2.5} />}
      </button>

      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
        <div
          style={{
            fontSize: '13px',
            fontWeight: 600,
            color: mistySkyTokens.textPrimary,
            lineHeight: '1.35',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {job.title}
        </div>
        <span
          style={{
            flexShrink: 0,
            fontSize: '11px',
            fontWeight: 600,
            padding: '2px 7px',
            borderRadius: '9999px',
            backgroundColor: mistySkyTokens.pillBg,
            color: mistySkyTokens.accentColor,
          }}
        >
          {job.matchScore}%
        </span>
      </div>

      <div
        style={{
          marginTop: '4px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '12px',
          color: MISTY_SKY_TEXT_SECONDARY,
        }}
      >
        <span>{job.company}</span>
        <span style={{ fontWeight: 500, color: mistySkyTokens.textPrimary }}>{job.salary}</span>
      </div>

      <div
        style={{
          marginTop: '4px',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          fontSize: '11px',
          color: MISTY_SKY_TEXT_MUTED,
        }}
      >
        <Clock size={11} />
        <span>{job.updatedAt}</span>
      </div>

      <div
        style={{
          marginTop: '8px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
        }}
      >
        <div style={{ display: 'flex', gap: '4px', overflow: 'hidden' }}>
          {job.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              style={{
                fontSize: '11px',
                color: MISTY_SKY_TEXT_SECONDARY,
                backgroundColor: 'rgba(226, 232, 240, 0.55)',
                padding: '1px 6px',
                borderRadius: '6px',
                whiteSpace: 'nowrap',
              }}
            >
              {tag}
            </span>
          ))}
        </div>

        {showQuickApply && (
          <button
            type="button"
            disabled={job.applied}
            onClick={(e) => {
              e.stopPropagation();
              onQuickApply?.(job.id);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11px',
              fontWeight: 500,
              padding: '3px 8px',
              borderRadius: '9999px',
              border: 'none',
              cursor: job.applied ? 'default' : 'pointer',
              backgroundColor: job.applied ? '#E2E8F0' : mistySkyTokens.accentColor,
              color: job.applied ? MISTY_SKY_TEXT_MUTED : '#FFFFFF',
            }}
          >
            {job.applied ? (
              '已投递'
            ) : (
              <>
                <Send size={10} />
                直投
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}
