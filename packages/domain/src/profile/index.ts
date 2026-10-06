import type { Profile, Job } from '../../../contracts/src/domain/career.js';
export function relevantEntries(p: Profile) {
  return p.entries.filter((e) => e.confirmed || e.kind === 'capability' || e.kind === 'fact');
}
export function hardExclusions(p: Profile) {
  return p.entries.filter((e) => e.kind === 'hard_constraint' && e.confirmed);
}
export function excludedTitle(p: Profile, job: Job) {
  const matches = hardExclusions(p)
    .filter((e) => ['exclude', 'exclude_title'].includes(e.key))
    .flatMap((e) =>
      e.value
        .split(/[,，;；\n]+/)
        .map((v) => v.trim())
        .filter((v) => v && job.title.toLocaleLowerCase().includes(v.toLocaleLowerCase()))
        .map((value) => ({ value, evidenceIds: e.evidenceIds })),
    );
  return matches.length
    ? {
        summary: `岗位名称命中已确认的排除词：${matches.map((m) => m.value).join('、')}`,
        value: 'LOW' as const,
        reasons: matches.map((m) => `已确认排除：${m.value}`),
        gaps: [] as string[],
        unknowns: [] as string[],
        evidenceIds: [...new Set(matches.flatMap((m) => m.evidenceIds))],
      }
    : undefined;
}
