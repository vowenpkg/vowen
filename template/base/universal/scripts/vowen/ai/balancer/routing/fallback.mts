import type { RoutingCandidate } from './types.mts'

export function deterministicRoutingOrder(
  candidates: readonly RoutingCandidate[],
): RoutingCandidate[] {
  return candidates.toSorted((left, right) => {
    return (
      left.model.catalogPriority - right.model.catalogPriority ||
      left.id.localeCompare(right.id)
    )
  })
}
