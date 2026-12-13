import type { DragEvent } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { JobListCard } from '../components/JobListCard.tsx';
import type { WebJobItem } from '../data/workbench-data.ts';
import { mistySkyTokens, MISTY_SKY_TEXT_MUTED, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

export type JobStatusFilter = 'ALL' | 'OPEN' | 'CLOSED';

interface JobLibraryPanelProps {
  jobs: WebJobItem[];
  query: string;
  onQueryChange: (value: string) => void;
  statusFilter?: JobStatusFilter;
  onStatusFilterChange?: (status: JobStatusFilter) => void;
  page?: number;
  totalPages?: number;
  openCount?: number;
  closedCount?: number;
  onPageChange?: (nextPage: number) => void;
  onSelectAllPage?: () => void;
  activeJobId: string | null;
  selectedJobIds: string[];
  onSelectJob: (jobId: string) => void;
  onToggleCheck: (jobId: string, shiftKey: boolean) => void;
  onDragStartJob: (e: DragEvent<HTMLDivElement>, jobId: string) => void;
}

export function JobLibraryPanel({
  jobs,
  query,
  onQueryChange,
  statusFilter = 'ALL',
  onStatusFilterChange,
  page = 1,
  totalPages = 1,
  openCount,
  closedCount,
  onPageChange,
  onSelectAllPage,
  activeJobId,
  selectedJobIds,
  onSelectJob,
  onToggleCheck,
  onDragStartJob,
}: JobLibraryPanelProps) {
  const multiSelectMode = selectedJobIds.length > 0;
  const computedOpen = openCount ?? jobs.filter((j) => !j.archived).length;
  const computedClosed = closedCount ?? jobs.filter((j) => j.archived).length;
  const computedAll = computedOpen + computedClosed;

  const filterPills: Array<{ key: JobStatusFilter; label: string; count: number }> = [
    { key: 'ALL', label: '全部', count: computedAll },
    { key: 'OPEN', label: '在招', count: computedOpen },
    { key: 'CLOSED', label: '已下架', count: computedClosed },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '10px 10px 6px 10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            backgroundColor: '#FFFFFF',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            borderRadius: '8px',
            padding: '6px 10px',
          }}
        >
          <Search size={14} color={MISTY_SKY_TEXT_MUTED} />
          <input
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            aria-label="筛选岗位"
            placeholder="搜索岗位或公司"
            style={{
              width: '100%',
              border: 'none',
              outline: 'none',
              fontSize: '12px',
              background: 'transparent',
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: '4px' }}>
          {filterPills.map((pill) => {
            const active = statusFilter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => onStatusFilterChange?.(pill.key)}
                style={{
                  flex: 1,
                  padding: '4px 6px',
                  borderRadius: '9999px',
                  border: `1px solid ${active ? mistySkyTokens.accentColor : mistySkyTokens.dividerColor}`,
                  backgroundColor: active ? mistySkyTokens.accentColor : '#FFFFFF',
                  color: active ? '#FFFFFF' : MISTY_SKY_TEXT_SECONDARY,
                  fontSize: '11px',
                  fontWeight: 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {pill.label} {pill.count}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', padding: '4px 10px 8px 10px' }}>
        {jobs.map((job) => (
          <JobListCard
            key={job.id}
            job={job}
            active={job.id === activeJobId}
            checked={selectedJobIds.includes(job.id)}
            multiSelectMode={multiSelectMode}
            onSelect={onSelectJob}
            onToggleCheck={onToggleCheck}
            onDragStartJob={onDragStartJob}
          />
        ))}
      </div>

      <div
        style={{
          height: '28px',
          flexShrink: 0,
          borderTop: `1px solid ${mistySkyTokens.dividerColor}`,
          padding: '0 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '11px',
          color: MISTY_SKY_TEXT_MUTED,
          backgroundColor: mistySkyTokens.leftPaneBg,
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            aria-label="上一页"
            disabled={page <= 1}
            onClick={() => onPageChange?.(Math.max(1, page - 1))}
            style={{
              width: '20px',
              height: '20px',
              borderRadius: '6px',
              border: 'none',
              background: 'transparent',
              color: page <= 1 ? '#CBD5E1' : MISTY_SKY_TEXT_SECONDARY,
              cursor: page <= 1 ? 'default' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ChevronLeft size={13} />
          </button>
          <span style={{ fontWeight: 600, color: MISTY_SKY_TEXT_SECONDARY }}>
            {page} / {Math.max(1, totalPages)}
          </span>
          <button
            type="button"
            aria-label="下一页"
            disabled={page >= totalPages}
            onClick={() => onPageChange?.(Math.min(totalPages, page + 1))}
            style={{
              width: '20px',
              height: '20px',
              borderRadius: '6px',
              border: 'none',
              background: 'transparent',
              color: page >= totalPages ? '#CBD5E1' : MISTY_SKY_TEXT_SECONDARY,
              cursor: page >= totalPages ? 'default' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ChevronRight size={13} />
          </button>
        </div>

        <button
          type="button"
          onClick={() => onSelectAllPage?.()}
          style={{
            padding: '2px 7px',
            borderRadius: '6px',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            backgroundColor: '#FFFFFF',
            color: MISTY_SKY_TEXT_SECONDARY,
            fontSize: '10px',
            cursor: 'pointer',
          }}
        >
          Ctrl+A 全选
        </button>
      </div>
    </div>
  );
}
