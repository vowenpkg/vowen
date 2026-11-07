/*
 * @file The out-of-harness memory sentinel: samples resident set size across
 *   the agent processes on this box and takes out a single runaway BEFORE the
 *   kernel takes out everything.
 *
 *   WHY IT LIVES HERE AND NOT IN A HOOK. A Claude Code hook runs INSIDE the
 *   process tree it would have to police. When one process walks to 90 GB the
 *   machine is already thrashing, and the OS kills the harness — so the hook
 *   that was supposed to react dies with it and never fires. Measured exactly
 *   that way: a session reached >90 GB, the process was killed, and
 *   stale-process-sweeper never ran. That sweeper is a Stop hook, and it hunts
 *   ORPHANS rather than a single live balloon, so neither its trigger nor its
 *   target matched the failure.
 *
 *   The balancer proxy is the keel's one always-on, supervised,
 *   outside-the-harness process (launchd / systemd, see ./service.mts). That
 *   makes it the only place a sentinel can watch a harness die and outlive it —
 *   the same reason the proxy supervisor is out-of-harness in the first place.
 *
 *   POSTURE. Report first, act once, never act on itself. A sentinel that kills
 *   the wrong process is worse than the OOM it prevents, so the candidate set
 *   is narrow, PID 1 and this process's own tree are excluded outright, and one
 *   sample never acts — a process must stay over the limit across two
 *   consecutive samples, which is what separates a runaway from a transient
 *   spike during a build.
 */

import { debugNs } from '@fleet/lib-stable/debug/output'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

import {
  advanceGrowthStreaks,
  executableOf,
  growingPileups,
  isSessionCriticalDaemon,
  nameGroupKey,
  parseProcessSamples,
  pileupCounts,
  PS_SAMPLE_ARGS,
  runawayLimitBytes,
} from '../../process/memory/runaway.mts'
import type { ProcessSample } from '../../process/memory/runaway.mts'

import { readLiveActiveRunPids } from '../../process/active-run-marker.mts'

const DEBUG_NS = 'keel:memory-sentinel'
const PROCESS_SAMPLE_TIMEOUT_MS = 1000

/**
 * Check once per second so an agent runaway is handled before it can consume
 * tens of gigabytes. The bounded async `ps` read keeps the proxy responsive.
 */
export const SENTINEL_SAMPLE_INTERVAL_MS = 1000

/**
 * One clearly runaway agent process is actionable on its first sample.
 */
export const EMERGENCY_RUNAWAY_LIMIT_BYTES = 24 * 1024 * 1024 * 1024

/**
 * Command substrings that mark a process the sentinel MAY act on.
 *
 * Deliberately narrow. Anything not named here is somebody else's process —
 * a database, an editor, a browser — and the sentinel has no business forming
 * an opinion about its memory. The NEVER-kill side is not restated here: it
 * lives in ../../process/memory/runaway.mts, which the turn-end sweeper reads
 * too, so the two enforcers cannot drift to different protected sets.
 */
const CANDIDATE_MARKERS: readonly string[] = [
  'claude',
  'node',
  'opencode',
  'vitest',
]

/**
 * Every process on the box, as `ps` reports it.
 *
 * The argument vector, the parse and the row shape all live in
 * `process/memory/runaway.mts`, so the sentinel and the turn-end sweeper read
 * the same machine. Returns an empty list when `ps` is unavailable or fails: a
 * sentinel that cannot see is a sentinel that does nothing, never one that
 * guesses.
 */
export function sampleProcesses(): ProcessSample[] {
  const result = spawnSync('ps', [...PS_SAMPLE_ARGS], { stdioString: true })
  if (result.status !== 0 || !result.stdout) {
    return []
  }
  return parseProcessSamples(String(result.stdout))
}

export async function sampleProcessesAsync(): Promise<ProcessSample[]> {
  const result = await spawn('ps', [...PS_SAMPLE_ARGS], {
    stdioString: true,
    throws: false,
    timeout: PROCESS_SAMPLE_TIMEOUT_MS,
  })
  if (result.code !== 0 || !result.stdout) {
    return []
  }
  return parseProcessSamples(String(result.stdout))
}

/**
 * True when the sentinel is allowed to act on `proc`.
 *
 * `selfPid` and PID 1 are excluded by identity rather than by command match,
 * because a command string can be spoofed or merely resemble the real thing.
 */
/**
 * True when the COUNT rung may act on `proc`.
 *
 * Deliberately looser than {@link isActionable}: no CANDIDATE_MARKERS check.
 * That allowlist is right for the size rung, where killing an unrecognized
 * large process is the dangerous move. It is wrong here — 90 copies of one
 * executable is a loop whatever the executable is, and the allowlist is
 * exactly why the sfw pile went unseen: `sfw` is not `claude`, `node`,
 * `opencode` or `vitest`, so all 981 members were filtered out before anything
 * counted them.
 *
 * Self, PID 1 and the session-critical set are still untouchable.
 */
export function isPileupActionable(
  proc: ProcessSample,
  options?: { readonly selfPid?: number | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const selfPid = opts.selfPid ?? process.pid
  if (proc.pid === selfPid || proc.pid <= 1) {
    return false
  }
  return !isSessionCriticalDaemon(proc.command)
}

export function isActionable(
  proc: ProcessSample,
  options?: { readonly selfPid?: number | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const selfPid = opts.selfPid ?? process.pid
  if (proc.pid === selfPid || proc.pid <= 1) {
    return false
  }
  // The shared never-kill list, so the sentinel and the turn-end sweeper
  // protect exactly the same processes.
  if (isSessionCriticalDaemon(proc.command)) {
    return false
  }
  if (/(?:^|\/)ra-jit(?:\.exe)?$/u.test(executableOf(proc.command))) {
    return true
  }
  const command = proc.command.toLowerCase()
  for (let i = 0, { length } = CANDIDATE_MARKERS; i < length; i += 1) {
    if (command.includes(CANDIDATE_MARKERS[i]!)) {
      return true
    }
  }
  return false
}

/**
 * The single worst actionable process over `limitBytes`, or undefined.
 *
 * ONE, not all: a box under memory pressure usually shows several processes
 * high, and killing the set turns one recoverable problem into several. The
 * worst offender is the one that made the box unhealthy.
 */
export function worstRunaway(
  procs: readonly ProcessSample[],
  limitBytes: number,
  options?: { readonly selfPid?: number | undefined } | undefined,
): ProcessSample | undefined {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const selfPid = opts.selfPid ?? process.pid
  let worst: ProcessSample | undefined
  for (let i = 0, { length } = procs; i < length; i += 1) {
    const proc = procs[i]!
    if (proc.rssBytes < limitBytes || !isActionable(proc, { selfPid })) {
      continue
    }
    if (worst === undefined || proc.rssBytes > worst.rssBytes) {
      worst = proc
    }
  }
  return worst
}

/**
 * Bytes as a short human string, for the one line this prints when it acts.
 */
export function formatBytes(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024)
  return gib >= 1
    ? `${gib.toFixed(1)} GiB`
    : `${Math.round(bytes / (1024 * 1024))} MiB`
}

/**
 * The biggest member of a pile.
 *
 * Not worstRunaway: that gates on CANDIDATE_MARKERS, which is the filter the
 * pile rung exists to bypass.
 */
export function largestMemberOf(
  procs: readonly ProcessSample[],
  executable: string,
): ProcessSample | undefined {
  let largest: ProcessSample | undefined
  for (let i = 0, { length } = procs; i < length; i += 1) {
    const proc = procs[i]!
    const own = executableOf(proc.command)
    // A pile is keyed either by full path or by the `*/name` spread key, and a
    // member has to match whichever one named it. Comparing only the full path
    // silently dropped every name-keyed pile: the verdict was computed and
    // then thrown away because no member could ever equal `*/sfw`.
    if (own !== executable && nameGroupKey(own) !== executable) {
      continue
    }
    if (largest === undefined || proc.rssBytes > largest.rssBytes) {
      largest = proc
    }
  }
  return largest
}

/**
 * What one sample decided, so a caller can log or assert on it without the
 * sentinel owning either.
 */
export interface SentinelVerdict {
  readonly action: 'killed' | 'none' | 'watching'
  /**
   * Count and combined RSS per executable for THIS sample. The caller threads
   * it into the next tick as `priorCounts`; growth is only visible across two.
   */
  readonly counts: ReadonlyMap<string, { count: number; rssBytes: number }>
  /**
   * Each executable's consecutive-rise streak, threaded into the next tick.
   */
  readonly growthStreaks: ReadonlyMap<string, number>
  readonly proc?: ProcessSample | undefined
  readonly reason: string
}

/**
 * The verdict for a pile that has grown on every recent sample, or undefined
 * when no pile qualifies.
 */
export function pileVerdict(
  actionable: readonly ProcessSample[],
  counts: ReadonlyMap<string, { count: number; rssBytes: number }>,
  streaks: ReadonlyMap<string, number>,
): SentinelVerdict | undefined {
  const { 0: pile } = growingPileups(streaks, actionable)
  if (pile === undefined) {
    return undefined
  }
  const largest = largestMemberOf(actionable, pile.executable)
  if (largest === undefined) {
    return undefined
  }
  return {
    action: 'killed',
    counts,
    growthStreaks: streaks,
    proc: largest,
    reason: `${pile.count} copies of ${pile.executable} holding ${formatBytes(pile.rssBytes)}, rising on every sample — a chain, not a fan-out`,
  }
}

/**
 * One sample. Returns what it did rather than printing, so the same function
 * covers the live service and a test.
 *
 * `priorPid` is the offender the LAST sample saw. A process must be the worst
 * offender twice running before it is killed — one sample cannot tell a
 * runaway from a build that briefly went wide, and the cost of being wrong is
 * somebody's work.
 */
export function sentinelTick(
  options?:
    | {
        readonly limitBytes?: number | undefined
        readonly activeRunPids?: ReadonlySet<number> | undefined
        readonly growthStreaks?: ReadonlyMap<string, number> | undefined
        readonly priorCounts?:
          | ReadonlyMap<string, { count: number; rssBytes: number }>
          | undefined
        readonly priorPid?: number | undefined
        readonly procs?: readonly ProcessSample[] | undefined
        readonly selfPid?: number | undefined
      }
    | undefined,
): SentinelVerdict {
  const opts = { __proto__: null, ...options } as NonNullable<
    Parameters<typeof sentinelTick>[0]
  >
  const limitBytes = opts.limitBytes ?? runawayLimitBytes()
  const selfPid = opts.selfPid ?? process.pid
  const samples = opts.procs ?? sampleProcesses()
  const protectedPids = activeRunDescendants(
    samples,
    opts.activeRunPids ?? readLiveActiveRunPids(),
  )
  const procs = samples.filter(proc => !protectedPids.has(proc.pid))
  // Only actionable processes are counted, so a browser's renderers are never
  // the finding on identity alone.
  const actionable = procs.filter(proc => isPileupActionable(proc, { selfPid }))
  const counts = pileupCounts(actionable)
  const streaks = advanceGrowthStreaks(
    opts.growthStreaks ?? new Map<string, number>(),
    opts.priorCounts ?? new Map<string, { count: number; rssBytes: number }>(),
    counts,
  )
  // Sustained growth is the ONLY thing that kills a pile. A count or size
  // threshold cannot tell a browser from a chain: Chrome held 52 processes and
  // 7.3 GiB on an idle machine here, past both.
  const pileKill = pileVerdict(actionable, counts, streaks)
  if (pileKill !== undefined) {
    return pileKill
  }
  const worst = worstRunaway(procs, limitBytes, { selfPid })
  if (worst === undefined) {
    return {
      action: 'none',
      counts,
      growthStreaks: streaks,
      reason: 'no process over the limit',
    }
  }
  if (opts.priorPid !== worst.pid) {
    if (worst.rssBytes >= EMERGENCY_RUNAWAY_LIMIT_BYTES) {
      return {
        action: 'killed',
        counts,
        growthStreaks: streaks,
        proc: worst,
        reason: `pid ${worst.pid} at ${formatBytes(worst.rssBytes)} — emergency limit ${formatBytes(EMERGENCY_RUNAWAY_LIMIT_BYTES)}`,
      }
    }
    return {
      action: 'watching',
      counts,
      growthStreaks: streaks,
      proc: worst,
      reason: `pid ${worst.pid} at ${formatBytes(worst.rssBytes)} — first sample over ${formatBytes(limitBytes)}`,
    }
  }
  return {
    action: 'killed',
    counts,
    growthStreaks: streaks,
    proc: worst,
    reason: `pid ${worst.pid} held ${formatBytes(worst.rssBytes)} across two samples, over the ${formatBytes(limitBytes)} limit`,
  }
}

/**
 * Start the sentinel on the supervised process. Returns a stop function.
 *
 * `unref` so the sentinel never keeps the proxy alive on its own: it is a
 * passenger on a process that exists for another reason, and a timer that
 * blocks exit would turn a clean shutdown into a hang.
 *
 * Every failure is swallowed. This runs on the balancer, and a sentinel bug
 * must not take down the proxy every agent call depends on.
 */
export function startMemorySentinel(
  options?:
    | {
        readonly intervalMs?: number | undefined
        readonly onVerdict?: ((verdict: SentinelVerdict) => void) | undefined
        readonly sample?: (() => Promise<readonly ProcessSample[]>) | undefined
      }
    | undefined,
): () => void {
  const opts = { __proto__: null, ...options } as NonNullable<
    Parameters<typeof startMemorySentinel>[0]
  >
  let priorPid: number | undefined
  let sampling = false
  let stopped = false
  // Growth is only visible across two samples, so the per-executable tally
  // from each tick is carried into the next.
  let priorCounts: ReadonlyMap<string, { count: number; rssBytes: number }> =
    new Map()
  let growthStreaks: ReadonlyMap<string, number> = new Map()
  async function tick(): Promise<void> {
    if (sampling || stopped) {
      return
    }
    sampling = true
    try {
      const procs = await (opts.sample ?? sampleProcessesAsync)()
      if (stopped) {
        return
      }
      const verdict = sentinelTick({
        growthStreaks,
        priorCounts,
        priorPid,
        procs,
      })
      growthStreaks = verdict.growthStreaks
      priorCounts = verdict.counts
      priorPid = verdict.proc?.pid
      if (verdict.action === 'none') {
        return
      }
      if (verdict.action === 'watching') {
        debugNs(DEBUG_NS, verdict.reason)
        return
      }
      // Loud, not debug: this ends somebody's process, so it says so on
      // stderr where a supervisor log keeps it.
      process.stderr.write(`ai-balancer memory sentinel: ${verdict.reason}\n`)
      opts?.onVerdict?.(verdict)
      if (verdict.proc) {
        process.kill(verdict.proc.pid, 'SIGTERM')
        priorPid = undefined
      }
    } catch (e) {
      debugNs(DEBUG_NS, `sample failed: ${String(e)}`)
    } finally {
      sampling = false
    }
  }
  const timer = setInterval(() => {
    void tick()
  }, opts?.intervalMs ?? SENTINEL_SAMPLE_INTERVAL_MS)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

function activeRunDescendants(
  procs: readonly ProcessSample[],
  roots: ReadonlySet<number>,
): Set<number> {
  const children = new Map<number, number[]>()
  for (const proc of procs) {
    const siblings = children.get(proc.ppid) ?? []
    siblings.push(proc.pid)
    children.set(proc.ppid, siblings)
  }
  const protectedPids = new Set(roots)
  const pending = [...roots]
  for (let index = 0; index < pending.length; index += 1) {
    for (const child of children.get(pending[index]!) ?? []) {
      if (!protectedPids.has(child)) {
        protectedPids.add(child)
        pending.push(child)
      }
    }
  }
  return protectedPids
}
