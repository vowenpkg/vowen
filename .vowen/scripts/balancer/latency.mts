/**
 * @file The balancer's rolling serve-latency baseline.
 *   WHY A BASELINE AND NOT A CONSTANT. "Slow" is not a fixed number here. A
 *   healthy serve is ~50 ms on a warm loopback path, but the honest figure
 *   depends on the machine, the provider, and the rung currently in use. A
 *   hard-coded threshold would either miss real degradation on a fast host or
 *   cry constantly on a slow one. So the balancer is measured against ITSELF.
 *   WHY THE MEDIAN. A cold start legitimately takes seconds — measured at
 *   7.6 s on the first request after a respawn. Averaging that in would drag
 *   the baseline up for a long time and blind the check to exactly the
 *   condition it exists to catch. The median of a small window ignores a
 *   single outlier entirely, so one cold start cannot move it.
 *   WHY A STREAK IS STORED HERE TOO. One slow request is not degradation; a
 *   run of them is. The counter has to survive between watchdog invocations
 *   because each one is a separate process, so it lives beside the samples.
 *   Best-effort throughout: an unreadable or corrupt store reads as "no
 *   baseline yet", which disables the degraded verdict rather than inventing
 *   one. A monitoring feature must never be the reason a turn fails.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isLatencyBreach } from './liveness.mts'

/**
 * How many recent serve times to keep.
 *
 * Small on purpose. The baseline should track the balancer's CURRENT normal —
 * after a restart onto a different rung, an old window would describe a
 * process that no longer exists. Nine samples is enough for a stable median
 * and short enough to forget a retired proxy quickly.
 */
export const SAMPLE_WINDOW = 9

/**
 * Samples required before a baseline is published.
 *
 * Below this the median is too easily set by one or two cold starts, so the
 * store reports no baseline and degradation is simply not judged.
 */
export const MIN_SAMPLES = 5

export interface LatencyStore {
  samples: number[]
  breachStreak: number
}

const EMPTY_STORE: LatencyStore = { breachStreak: 0, samples: [] }

/**
 * Where the store lives, alongside the other vowen runtime caches.
 */
export function latencyPath(
  options?: { home?: string | undefined } | undefined,
): string {
  const { home } = { __proto__: null, ...options } as {
    home?: string | undefined
  }
  return path.join(
    home ?? os.homedir(),
    '.cache',
    'vowen',
    'balancer-latency.json',
  )
}

/**
 * Read the store, or an empty one when absent/corrupt.
 */
export function readLatencyStore(
  options?: { home?: string | undefined } | undefined,
): LatencyStore {
  try {
    const raw = JSON.parse(
      readFileSync(latencyPath(options), 'utf8'),
    ) as unknown
    if (!raw || typeof raw !== 'object') {
      return { ...EMPTY_STORE }
    }
    const parsed = raw as Partial<LatencyStore>
    const samples = Array.isArray(parsed.samples)
      ? parsed.samples.filter(n => typeof n === 'number' && n >= 0)
      : []
    const breachStreak =
      typeof parsed.breachStreak === 'number' && parsed.breachStreak >= 0
        ? parsed.breachStreak
        : 0
    return { breachStreak, samples: samples.slice(-SAMPLE_WINDOW) }
  } catch {
    // Absent or unreadable: no baseline, so no degraded verdict.
    return { ...EMPTY_STORE }
  }
}

/**
 * Persist the store. Best-effort: a failed write costs a sample, not a turn.
 */
export function writeLatencyStore(
  store: LatencyStore,
  options?: { home?: string | undefined } | undefined,
): void {
  try {
    const file = latencyPath(options)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(store), 'utf8')
  } catch {
    // Nothing actionable; the next invocation samples again.
  }
}

/**
 * The median of the window, or `undefined` below {@link MIN_SAMPLES}.
 *
 * Returning `undefined` rather than a provisional number is deliberate: a
 * caller cannot accidentally compare against a baseline built from two cold
 * starts, because there is nothing to compare against.
 */
export function baselineFrom(samples: readonly number[]): number | undefined {
  if (samples.length < MIN_SAMPLES) {
    return undefined
  }
  const sorted = [...samples].toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!
}

/**
 * Fold one observation into the store, returning the next store and the
 * baseline/streak the caller should judge against.
 *
 * The baseline is computed BEFORE the new sample is folded in. Otherwise a
 * degraded reading would raise the very baseline it is being measured against,
 * and a balancer that slowly got worse would keep looking normal — the
 * boiling-frog failure this check exists to avoid.
 *
 * A breaching sample is recorded in the streak but NOT added to the window,
 * for the same reason: the window must describe healthy behavior.
 */
export function recordServeSample(
  store: LatencyStore,
  serveMs: number,
): { store: LatencyStore; baselineMs: number | undefined; streak: number } {
  const baselineMs = baselineFrom(store.samples)
  const breached = isLatencyBreach(serveMs, baselineMs)
  const streak = breached ? store.breachStreak + 1 : 0
  const samples = breached
    ? store.samples
    : [...store.samples, serveMs].slice(-SAMPLE_WINDOW)
  return { baselineMs, store: { breachStreak: streak, samples }, streak }
}

/**
 * Forget everything. Called after a restart: the samples described the process
 * that was just retired, and the replacement's cold start must not be judged
 * against its predecessor's warm numbers.
 */
export function resetLatencyStore(
  options?: { home?: string | undefined } | undefined,
): void {
  writeLatencyStore({ ...EMPTY_STORE }, options)
}
