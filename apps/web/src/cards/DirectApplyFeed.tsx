import type { DragEvent } from 'react';
import { JobListCard } from '../components/JobListCard.tsx';
import type { WebJobItem } from '../data/workbench-data.ts';

interface DirectApplyFeedProps {
  jobs: WebJobItem[];
  activeJobId: string | null;
  selectedJobIds: string[];
  onSelectJob: (jobId: string) => void;
  onToggleCheck: (jobId: string, shiftKey: boolean) => void;
  onQuickApply: (jobId: string) => void;
  onDragStartJob: (e: DragEvent<HTMLDivElement>, jobId: string) => void;
}

export function DirectApplyFeed({
  jobs,
  activeJobId,
  selectedJobIds,
  onSelectJob,
  onToggleCheck,
  onQuickApply,
  onDragStartJob,
}: DirectApplyFeedProps) {
  const recommendedJobs = jobs.filter((job) => job.recommended && !job.archived);
  const multiSelectMode = selectedJobIds.length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px' }}>
      {recommendedJobs.map((job) => (
        <JobListCard
          key={job.id}
          job={job}
          active={job.id === activeJobId}
          checked={selectedJobIds.includes(job.id)}
          multiSelectMode={multiSelectMode}
          showQuickApply
          onSelect={onSelectJob}
          onToggleCheck={onToggleCheck}
          onQuickApply={onQuickApply}
          onDragStartJob={onDragStartJob}
        />
      ))}
    </div>
  );
}
