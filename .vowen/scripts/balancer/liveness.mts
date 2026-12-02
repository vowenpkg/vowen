/**
 * @file Telling a LISTENING balancer apart from a SERVING one. `/health`
 *   answers from the HTTP layer and says nothing about whether a request can
 *   get through. A proxy whose upstream socket has stopped progressing still
 *   returns 200 instantly while every real request hangs until the client gives
 *   up — which reaches the operator as "Request timed out" and reads as a
 *   client or network fault, not as a daemon that needs restarting. The
 *   watchdog was blind to exactly this: it probes `/health`, sees 200, and
 *   concludes there is nothing to revive. A dead balancer it fixes; a stalled
 *   one it protects. So liveness has THREE states, not two. `serving` and
 *   `down` are the easy ones. `stalled` — listening but not answering a real
 *   request inside the budget — is the one worth naming, because the remedy is
 *   the same as for `down` (restart) while the symptom looks like neither. Pure
 *   decision logic; the caller does the I/O and supplies the observations.
 */

/**
 * What the balancer is actually doing.
 */
export type BalancerLiveness = 'degraded' | 'down' | 'serving' | 'stalled'

/**
 * How many times slower than its own baseline a served request may be before
 * it counts as a breach.
 *
 * Twenty, because the gap between healthy and broken here is not subtle.
 * Measured on a real incident: the healthy serve path is ~50 ms and the
 * degraded one was 6.3 s — a 126x gap. A multiple this loose cannot fire on
 * ordinary jitter, and anything that clears it is not slow, it is broken.
 */
export const DEGRADED_MULTIPLE = 20

/**
 * Absolute floor below which nothing is ever called degraded.
 *
 * Guards the small-baseline trap: a 5 ms baseline makes 100 ms a "20x breach",
 * which is nonsense — 100 ms is fine. Degradation has to be slow in absolute
 * terms as well as relative ones.
 */
export const DEGRADED_FLOOR_MS = 1000

/**
 * Consecutive breaches required before declaring `degraded`.
 *
 * This is the whole defense against the cold start. A freshly respawned
 * balancer legitimately takes seconds on its first request — measured at 7.6 s
 * — and a single-sample rule would restart it for that, then restart the
 * replacement for the same reason, forever. Requiring a STREAK means a
 * one-off slow request is absorbed while a genuinely sick balancer, which is
 * slow on every request, is caught within a few prompts.
 */
export const DEGRADED_STREAK = 3

/**
 * How long a real request may take before the balancer counts as stalled.
 *
 * Generous on purpose. A loopback hop plus a provider round-trip is normally
 * well under a second, but a cold connection or a slow provider is not a stall,
 * and restarting a merely-slow balancer would drop in-flight work to fix
 * nothing. The budget is for detecting a HANG, not for policing latency.
 */
export const SERVE_BUDGET_MS = 10_000

export interface LivenessObservation {
  /**
   * Whether `/health` answered 2xx.
   */
  readonly healthOk: boolean
  /**
   * Whether a real request completed at all, at ANY status. A 401 or a 500 is
   * still a served request: the path worked and the balancer is not stalled.
   * Only "no answer inside the budget" counts as failure.
   */
  readonly served: boolean
  /**
   * How long the served request took. Omitted when nothing was served.
   */
  readonly serveMs?: number | undefined
  /**
   * The balancer's own established healthy serve time. Omitted until enough
   * samples exist — without it, degradation is not judged at all, because
   * "slow" has no meaning until "normal" is known.
   */
  readonly baselineMs?: number | undefined
  /**
   * How many consecutive observations, INCLUDING this one, have breached.
   * Supplied by the caller, which owns the persistence.
   */
  readonly breachStreak?: number | undefined
}

/**
 * Whether one served request is slower than the baseline allows.
 *
 * Both conditions must hold: past the multiple AND past the absolute floor.
 * Pure and exported so the caller can advance its streak counter without
 * re-deriving the rule.
 */
export function isLatencyBreach(
  serveMs: number | undefined,
  baselineMs: number | undefined,
): boolean {
  if (
    typeof serveMs !== 'number' ||
    typeof baselineMs !== 'number' ||
    baselineMs <= 0
  ) {
    return false
  }
  return serveMs > baselineMs * DEGRADED_MULTIPLE && serveMs > DEGRADED_FLOOR_MS
}

/**
 * Judge one observation.
 *
 * `healthOk && !served` is the case this whole module exists for. Note it is
 * NOT reported as `down`: the distinction matters to the operator, because a
 * stalled balancer holds the port and a naive start would collide with it
 * rather than replace it.
 */
export function judgeLiveness(
  observation: LivenessObservation,
): BalancerLiveness {
  if (!observation.healthOk) {
    return 'down'
  }
  if (!observation.served) {
    return 'stalled'
  }
  // Served, but far slower than this balancer's own normal, for long enough
  // that a cold start cannot explain it.
  if (
    isLatencyBreach(observation.serveMs, observation.baselineMs) &&
    (observation.breachStreak ?? 0) >= DEGRADED_STREAK
  ) {
    return 'degraded'
  }
  return 'serving'
}

/**
 * Whether this state calls for a restart.
 *
 * Both `down` and `stalled` do, and that is the point: the operator-visible
 * symptoms differ wildly - connection refused versus a hang - but the fix is
 * one thing.
 */
export function needsRestart(state: BalancerLiveness): boolean {
  return state !== 'serving'
}

/**
 * Whether the port must be cleared before starting a replacement.
 *
 * A stalled or degraded proxy is still LISTENING, so a plain spawn loses the
 * race to EADDRINUSE and the sick process keeps serving. Both have to be
 * retired first. A down balancer holds nothing, so there is nothing to clear.
 */
export function requiresPortRetire(state: BalancerLiveness): boolean {
  return state === 'degraded' || state === 'stalled'
}

/**
 * The one-line reason, for a nudge that has to explain itself in a sentence.
 */
export function livenessReason(state: BalancerLiveness): string | undefined {
  if (state === 'serving') {
    return undefined
  }
  if (state === 'stalled') {
    return 'the balancer answers /health but did not serve a request; it is stalled, not dead'
  }
  if (state === 'degraded') {
    return `the balancer serves, but ${DEGRADED_STREAK}+ requests running over ${DEGRADED_MULTIPLE}x its own baseline; slow, not hung`
  }
  return 'the balancer is not answering on its port'
}
