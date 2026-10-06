import type { Task } from '../../../contracts/src/domain/career.js';
import { DomainError } from '../common.js';
const next: Record<Task['status'], Task['status'][]> = {
  QUEUED: ['PREPARING', 'CANCELLED', 'FAILED'],
  PREPARING: ['NEEDS_REVIEW', 'CANCELLED', 'FAILED'],
  NEEDS_REVIEW: ['PREPARING', 'READY', 'CANCELLED', 'FAILED'],
  READY: ['NEEDS_REVIEW', 'AWAITING_CONFIRMATION', 'CANCELLED'],
  AWAITING_CONFIRMATION: ['NEEDS_REVIEW', 'COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  FAILED: ['QUEUED'],
};
export function transitionTask(task: Task, status: Task['status']) {
  if (task.status !== status && !next[task.status].includes(status))
    throw new DomainError('INVALID_TRANSITION', `无法从 ${task.status} 转为 ${status}`, 409);
  return { ...task, status };
}
