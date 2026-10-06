import type { Job } from '../../../contracts/src/domain/career.js';
export interface SourcePort {
  scan(
    board: string,
    signal: AbortSignal,
  ): Promise<
    Array<Pick<Job, 'title' | 'company' | 'text' | 'url' | 'sourceKey'> & { location?: string }>
  >;
  read(
    board: string,
    key: string,
    signal: AbortSignal,
  ): Promise<{ text: string; url: string; fetchedAt: string }>;
}
