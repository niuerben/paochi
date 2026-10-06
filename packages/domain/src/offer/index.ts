import type { Offer } from '../../../contracts/src/domain/career.js';
import { DomainError } from '../common.js';
export function changeOffer(
  o: Offer,
  action:
    | 'offer_like'
    | 'offer_dislike'
    | 'offer_mixed'
    | 'offer_accept'
    | 'offer_decline'
    | 'offer_consider',
  confirmed = false,
) {
  if (action === 'offer_accept' || action === 'offer_decline') {
    if (o.decision !== 'UNDECIDED')
      throw new DomainError('INVALID_TRANSITION', '录用决定已结束', 409);
    if (!confirmed) throw new DomainError('CONFIRMATION_REQUIRED', '请确认这次录用决定', 409);
    return {
      ...o,
      decision: action === 'offer_accept' ? ('ACCEPTED' as const) : ('DECLINED' as const),
    };
  }
  return {
    ...o,
    attitude:
      action === 'offer_like'
        ? ('LIKE' as const)
        : action === 'offer_dislike'
          ? ('DISLIKE' as const)
          : action === 'offer_mixed'
            ? ('MIXED' as const)
            : o.attitude,
  };
}
