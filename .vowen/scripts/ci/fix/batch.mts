export const CI_FIX_BATCH_QUIET_MS = 2000
export const CI_FIX_BATCH_MAX_COLLECTION_MS = 5000
export const CI_FIX_BATCH_REFRESH_LIMIT = 1

export interface CiFixFollowupEvent {
  readonly repository: string
  readonly destination: string
  readonly trustContext: string
  readonly repairScope: string
  readonly sourceSha: string
  readonly observedAtMs: number
}

export interface CiFixFollowupBatch {
  readonly key: string
  readonly repository: string
  readonly destination: string
  readonly trustContext: string
  readonly repairScope: string
  readonly sourceShas: readonly string[]
  readonly firstObservedAtMs: number
  readonly lastObservedAtMs: number
}

export interface CiFixRefreshDecision {
  readonly refresh: boolean
  readonly retries: number
}

export function nextCiFixBatchCollectionTime(
  firstObservedAtMs: number,
  lastObservedAtMs: number,
): number {
  assertFiniteTimestamp(firstObservedAtMs)
  assertFiniteTimestamp(lastObservedAtMs)
  if (lastObservedAtMs < firstObservedAtMs) {
    throw new Error('Last event time must be at or after first event time')
  }
  return Math.min(
    lastObservedAtMs + CI_FIX_BATCH_QUIET_MS,
    firstObservedAtMs + CI_FIX_BATCH_MAX_COLLECTION_MS,
  )
}

export function collectCiFixFollowupBatch(
  events: readonly CiFixFollowupEvent[],
  lane: Pick<
    CiFixFollowupEvent,
    'repository' | 'destination' | 'trustContext' | 'repairScope'
  >,
  orderedAncestorShas: readonly string[],
): CiFixFollowupBatch | undefined {
  assertLane(lane)
  const ancestors = new Set<string>()
  for (const sha of orderedAncestorShas) {
    assertSha(sha)
    if (ancestors.has(sha)) {
      throw new Error(`Duplicate ancestor SHA: ${sha}`)
    }
    ancestors.add(sha)
  }

  const matching: CiFixFollowupEvent[] = []
  const matchingBySha = new Map<string, number>()
  for (const event of events) {
    assertEvent(event)
    if (
      event.repository !== lane.repository ||
      event.destination !== lane.destination ||
      event.trustContext !== lane.trustContext ||
      event.repairScope !== lane.repairScope ||
      !ancestors.has(event.sourceSha)
    ) {
      continue
    }
    const priorIndex = matchingBySha.get(event.sourceSha)
    if (priorIndex === undefined) {
      matchingBySha.set(event.sourceSha, matching.length)
      matching.push(event)
    } else if (event.observedAtMs < matching[priorIndex]!.observedAtMs) {
      matching[priorIndex] = event
    }
  }
  if (matching.length === 0) {
    return undefined
  }

  const ancestorOrder = new Map(
    orderedAncestorShas.map((sha, index) => [sha, index]),
  )
  matching.sort(
    (left, right) =>
      ancestorOrder.get(left.sourceSha)! - ancestorOrder.get(right.sourceSha)!,
  )
  let firstObservedAtMs = Number.POSITIVE_INFINITY
  let lastObservedAtMs = Number.NEGATIVE_INFINITY
  for (let index = 0; index < matching.length; index++) {
    const event = matching[index]!
    firstObservedAtMs = Math.min(firstObservedAtMs, event.observedAtMs)
    lastObservedAtMs = Math.max(lastObservedAtMs, event.observedAtMs)
  }
  return {
    key: JSON.stringify([
      lane.repository,
      lane.destination,
      lane.trustContext,
      lane.repairScope,
    ]),
    repository: lane.repository,
    destination: lane.destination,
    trustContext: lane.trustContext,
    repairScope: lane.repairScope,
    sourceShas: matching.map(event => event.sourceSha),
    firstObservedAtMs,
    lastObservedAtMs,
  }
}

export function decideCiFixFollowupRefresh(
  refreshesAlreadyUsed: number,
  retries: number,
): CiFixRefreshDecision {
  if (!Number.isSafeInteger(refreshesAlreadyUsed) || refreshesAlreadyUsed < 0) {
    throw new Error('Refresh count must be a non-negative integer')
  }
  if (!Number.isSafeInteger(retries) || retries < 0) {
    throw new Error('Retry count must be a non-negative integer')
  }
  return {
    refresh: refreshesAlreadyUsed < CI_FIX_BATCH_REFRESH_LIMIT,
    retries,
  }
}

function assertEvent(event: CiFixFollowupEvent): void {
  assertLane(event)
  assertSha(event.sourceSha)
  assertFiniteTimestamp(event.observedAtMs)
}

function assertLane(
  lane: Pick<
    CiFixFollowupEvent,
    'repository' | 'destination' | 'trustContext' | 'repairScope'
  >,
): void {
  for (const name of [
    'repository',
    'destination',
    'trustContext',
    'repairScope',
  ] as const) {
    const value = lane[name]
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Invalid ${name}: expected a non-empty string`)
    }
  }
}

function assertSha(sha: string): void {
  // Receipt SHAs use lowercase hexadecimal.
  if (typeof sha !== 'string' || !/^[a-f\d]{40}$/u.test(sha)) {
    throw new Error(
      'Source SHA must contain 40 lowercase hexadecimal characters',
    )
  }
}

function assertFiniteTimestamp(timestamp: number): void {
  if (!Number.isFinite(timestamp)) {
    throw new Error('Event timestamp must be finite')
  }
}
