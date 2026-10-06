import type { Opportunity } from '../../../contracts/src/domain/career.js';
export function feedbackOpportunity(
  o: Opportunity,
  action: 'like' | 'dislike' | 'later' | 'prepare',
) {
  return {
    ...o,
    interest:
      action === 'like'
        ? ('LIKE' as const)
        : action === 'dislike'
          ? ('DISLIKE' as const)
          : o.interest,
    handling:
      action === 'later'
        ? ('LATER' as const)
        : action === 'prepare'
          ? ('PREPARING' as const)
          : action === 'dislike'
            ? ('ARCHIVED' as const)
            : o.handling,
  };
}
