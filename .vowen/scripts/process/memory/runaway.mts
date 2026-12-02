/*
 * @file The ONE definition of "this process is using too much memory" and
 *   "this process must never be killed", shared by the in-harness sweeper and
 *   the out-of-harness sentinel.
 *
 *   TWO ENFORCERS, ONE RULE. `.claude/hooks/vowen/stale-process-sweeper` runs
 *   at turn-end inside Claude Code and reaps ORPHANS.
 *   `.vowen/scripts/ai/balancer/memory-sentinel.mts` rides the supervised
 *   balancer proxy, outside the harness, and takes out a single live RUNAWAY.
 *   They catch different failures, but they answer the same two questions, and
 *   two copies of those answers is how one gets a threshold the other does not.
 *
 *   WHY BOTH ARE NEEDED. A hook cannot police the tree it runs inside: when a
 *   session walked past 90 GB the kernel killed the harness, so the Stop hook
 *   never fired. The sentinel survives that because its host is supervised by
 *   launchd/systemd rather than by the session. The sweeper still matters
 *   because an orphan pile is invisible to a per-process limit — 28 typechecks
 *   at 250 MB each is 14.9 GB of swap with no single offender.
 *
 *   BUNDLING. The sweeper is a hook, so this module is pulled into
 *   `.claude/hooks/vowen/_dist/vowen-pack.generated.cjs` at build time. It therefore
 *   stays dep-0 on the vowen: `node:` builtins and local helpers only, no external imports
 *   from `.claude/`, and no dynamic `import()` (see hook-bundle doctrine).
 */

import { existsSync } from 'node:fs'
import os from 'node:os'

import { normalizePath } from '../../paths/normalize.mts'

/**
 * Processes that must NEVER be killed, by either enforcer, in any mode.
 *
 * The ai-balancer proxy is the live `ANTHROPIC_BASE_URL` backend the current
 * session routes through, and it runs detached (PPID 1) ON PURPOSE, which is
 * exactly the shape the sweeper's orphan heuristic hunts. Killing it breaks
 * the session doing the killing. The sentinel needs the same list for a
 * different reason: it RUNS on that proxy, so without this it could take out
 * its own host.
 *
 * Keyed on script-path segments so a different node binary, checkout location,
 * or flag set still matches. Over-matching only ever SKIPS a kill, which is
 * the safe direction.
 */
export const SESSION_CRITICAL_PATTERNS: readonly RegExp[] = [
  // `node …/.vowen/scripts/ai/balancer/proxy.mts --port 7778`
  /ai\/balancer\/proxy\.mts/,
  // The supervisor that restarts the proxy. Killing it turns a transient
  // outage into a permanent one.
  /ai\/balancer\/service\.mts/,
  // The sentinel's own module name, for the case where it is spawned directly
  // rather than imported by the proxy.
  /memory-sentinel/,
  // Single `/` only: the command is normalized before matching, so a win32
  // command line arrives `/`-separated.
]

/**
 * True when `command` names a process no enforcer may kill.
 */
export function isSessionCriticalDaemon(command: string): boolean {
  // Normalize first, then match `/` only: one representation across
  // darwin/linux/win32 instead of a dual-separator class in every pattern.
  const normalized = normalizePath(command)
  for (let i = 0, { length } = SESSION_CRITICAL_PATTERNS; i < length; i += 1) {
    if (SESSION_CRITICAL_PATTERNS[i]!.test(normalized)) {
      return true
    }
  }
  return false
}

/**
 * Bytes in a kibibyte and a gibibyte. Named so a threshold reads in the unit
 * it is reasoned about, rather than as a chain of 1024s a reader has to
 * multiply out.
 */
export const KIB = 1024

export const MIB = 1024 * 1024

export const GIB = 1024 * 1024 * 1024

/**
 * Per-process RSS floor for the sweeper's "this ONE worker looks sick" test,
 * in KiB. Paired with an elapsed and a CPU test — a worker must fail all
 * three, so a healthy short burst is untouched.
 */
export const STUCK_MIN_RSS_KB = 500 * KIB

/**
 * A swarm is judged by its total, not by each member.
 *
 * The per-process floor asks whether ONE worker looks sick, which is the wrong
 * question for a pile: 28 concurrent typechecks each held 200-300 MB, every one
 * under STUCK_MIN_RSS_KB, and together 14.9 GB of swap at load average 225.
 * Judged individually all 28 were spared while the machine died. At this many
 * live members the swarm itself is the finding and members drop to the
 * aggregate floor.
 */
export const SWARM_MIN_COUNT = 8

export const SWARM_MIN_RSS_KB = 100 * KIB

/**
 * Copies of ONE executable that make the count itself the finding.
 *
 * Size-based rungs cannot see a spawn chain. A wrapper that re-invokes itself
 * produces processes far too small to trip any of them: 981 copies of `sfw` at
 * ~65 MB each held 57 GB and drove swap to 32.5 GB, and every copy sat under
 * SWARM_MIN_RSS_KB, under STUCK_MIN_RSS_KB, and three orders of magnitude
 * under runawayLimitBytes. Nothing fired, and the machine froze.
 *
 * 64 clears real parallelism by a wide margin — a build fans out to roughly
 * one worker per core, and the widest pile this vowen has recorded from honest
 * work was 28 concurrent typechecks. Anything at 64 is a loop, not a fan-out.
 */
export const PILEUP_MIN_COUNT = 64

/**
 * Fraction of total system memory ONE executable's pile may hold.
 *
 * Count alone is the wrong axis on its own: 64 copies is ~4 GB at 65 MB each,
 * but ~32 GB at 500 MB each, and by then the box is gone. This trips first
 * whenever members are large, and the count trips first whenever they are
 * small. A pile is a finding when EITHER fires.
 *
 * An eighth of the machine in copies of a single executable is already beyond
 * anything honest work produces — the widest recorded fan-out here, 28
 * typechecks at 250 MB, is 7 GB on a 36 GB box and sits under it.
 */
export const PILEUP_TOTAL_MEMORY_FRACTION = 0.125

/**
 * Absolute floor for the pile budget, so a large box does not get a budget so
 * high that a pile has to reach absurd size before anything notices.
 */
export const PILEUP_FLOOR_BYTES = 4 * GIB

/**
 * The combined RSS at which one executable's pile is a runaway.
 */
export function pileupLimitBytes(
  options?: { readonly totalBytes?: number | undefined } | undefined,
): number {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const totalBytes = opts.totalBytes ?? os.totalmem()
  return Math.min(
    PILEUP_FLOOR_BYTES,
    Math.floor(totalBytes * PILEUP_TOTAL_MEMORY_FRACTION),
  )
}

/**
 * Copies of one executable that make a GROWING pile a finding.
 *
 * Every threshold is a lagging indicator: by the time a pile is 64 processes
 * or 4 GB, the damage is done and the box is already swapping. What separates
 * a spawn chain from honest work is not its size but its shape — a chain adds
 * members every sample and never stops, while a build's fan-out appears at
 * once and then holds flat or shrinks as workers finish.
 *
 * 12 is low enough to catch a chain seconds in and high enough that a fan-out
 * ramping up over two samples does not qualify on its own; it must ALSO still
 * be growing.
 */
export const PILEUP_GROWTH_MIN_COUNT = 12

/**
 * Consecutive samples a pile must grow before it is a finding.
 *
 * One increment is not a chain. A browser gains renderers when a tab opens and
 * loses them when it closes; a build's pool churns as workers finish and
 * restart. Measured on an idle machine, Chrome alone held 52 processes and
 * 7.3 GiB under one executable, so any rung keyed on a single sample's count
 * or size kills a browser.
 *
 * A spawn chain is the only pile that rises on EVERY sample and never falls:
 * the sfw loop added roughly one process per second for 18 minutes without a
 * single decrease. Three consecutive rises is a shape nothing healthy holds.
 */
export const PILEUP_GROWTH_SAMPLES = 3

/**
 * Distinct parent directories one binary NAME must span before the name itself
 * becomes a group.
 *
 * A chain that varies its install path each spawn defeats grouping by full
 * path: `/tmp/sfw-1/sfw`, `/tmp/sfw-2/sfw`, and so on are all distinct, so 250
 * of them read as 250 unrelated processes. What they share is the binary name
 * and nothing else, which is a shape honest software does not have.
 *
 * Measured on an idle machine here, the widest legitimate spread was THREE
 * parents for one name (1Password), then two apiece for Slack, OrbStack,
 * Notion and node. Eight leaves that untouched.
 *
 * Deliberately an exact name match rather than a similarity score. A fuzzy
 * index deciding which processes to kill can merge unrelated binaries, and the
 * cost of a false merge is somebody's work; exact-name-plus-spread is
 * deterministic, explainable in a log line, and testable without a corpus.
 */
export const PILEUP_DISTINCT_PARENTS = 8

/**
 * The group key for a binary NAME, distinguished from a full path so the two
 * never collide in one map.
 */
export function nameGroupKey(executable: string): string {
  const slash = executable.lastIndexOf('/')
  return `*/${slash === -1 ? executable : executable.slice(slash + 1)}`
}

/**
 * Executables whose pile grew between two samples and is already past
 * {@link PILEUP_GROWTH_MIN_COUNT}, worst growth first.
 *
 * `prior` is the previous sample's count per executable. An executable ABSENT
 * from it is not a finding: the first tick has no prior at all, so treating
 * absence as zero would read every pile that already existed at startup as
 * growth and kill it. A chain that appears entirely within one interval is
 * caught on the tick after, which costs one interval and no false kills.
 *
 * Growth alone is not enough and neither is the floor alone: a build ramping
 * 4 -> 8 workers is growing but small, and 12 idle helpers are at the floor but
 * flat. A chain is the only thing that is both.
 */
export function growingPileups(
  streaks: ReadonlyMap<string, number>,
  procs: readonly ProcessSample[],
  options?:
    | {
        readonly minCount?: number | undefined
        readonly minSamples?: number | undefined
      }
    | undefined,
): CommandPileup[] {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const minCount = opts.minCount ?? PILEUP_GROWTH_MIN_COUNT
  const minSamples = opts.minSamples ?? PILEUP_GROWTH_SAMPLES
  const current = pileupCounts(procs)
  const out: CommandPileup[] = []
  for (const [executable, group] of current) {
    if (group.count < minCount) {
      continue
    }
    if ((streaks.get(executable) ?? 0) < minSamples) {
      continue
    }
    out.push({ count: group.count, executable, rssBytes: group.rssBytes })
  }
  out.sort((a, b) => b.count - a.count)
  return out
}

/**
 * Advance each executable's consecutive-rise streak.
 *
 * A rise increments, anything else resets to zero. Resetting on a plateau as
 * well as on a fall is what separates a chain from a pool that churns: a pool
 * stops rising the moment a worker finishes, a chain never does.
 */
export function advanceGrowthStreaks(
  streaks: ReadonlyMap<string, number>,
  prior: ReadonlyMap<string, { count: number; rssBytes: number }>,
  current: ReadonlyMap<string, { count: number; rssBytes: number }>,
): Map<string, number> {
  const next = new Map<string, number>()
  for (const [executable, group] of current) {
    const before = prior.get(executable)
    if (before !== undefined && group.count > before.count) {
      next.set(executable, (streaks.get(executable) ?? 0) + 1)
    }
  }
  return next
}

/**
 * Count and combined RSS per executable, the shared tally both pile rungs read.
 */
export function pileupCounts(
  procs: readonly ProcessSample[],
  options?: { readonly minParents?: number | undefined } | undefined,
): Map<string, { count: number; rssBytes: number }> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const minParents = opts.minParents ?? PILEUP_DISTINCT_PARENTS
  const groups = new Map<string, { count: number; rssBytes: number }>()
  const byName = new Map<
    string,
    { count: number; parents: Set<string>; rssBytes: number }
  >()
  for (let i = 0, { length } = procs; i < length; i += 1) {
    const proc = procs[i]!
    const executable = executableOf(proc.command)
    if (!executable) {
      continue
    }
    const group = groups.get(executable) ?? { count: 0, rssBytes: 0 }
    group.count += 1
    group.rssBytes += proc.rssBytes
    groups.set(executable, group)

    const key = nameGroupKey(executable)
    const named = byName.get(key) ?? {
      count: 0,
      parents: new Set<string>(),
      rssBytes: 0,
    }
    named.count += 1
    named.rssBytes += proc.rssBytes
    const slash = executable.lastIndexOf('/')
    named.parents.add(slash === -1 ? '' : executable.slice(0, slash))
    byName.set(key, named)
  }
  // A name only becomes its own group once it spans enough distinct parents to
  // be path variation rather than two copies of an ordinary app.
  for (const [key, named] of byName) {
    if (named.parents.size >= minParents) {
      groups.set(key, { count: named.count, rssBytes: named.rssBytes })
    }
  }
  return groups
}

/**
 * One row of `ps` output, in the units callers reason in.
 *
 * The superset both enforcers need: the sentinel reads `command`, `pid` and
 * `rssBytes`; the sweeper additionally reads `ppid`, `elapsedSec` and `pcpu`.
 * One shape, because two is how the two enforcers drift onto different views
 * of the same machine.
 */
export interface ProcessSample {
  readonly command: string
  /**
   * Seconds since the process started.
   */
  readonly elapsedSec: number
  /**
   * Instantaneous CPU percentage, as `ps` reports it.
   */
  readonly pcpu: number
  readonly pid: number
  readonly ppid: number
  /**
   * Resident set size in BYTES. `ps` reports KiB on macOS and Linux alike, and
   * the conversion happens once here so no caller repeats it.
   */
  readonly rssBytes: number
}

/**
 * A pile of one executable, as {@link commandPileups} reports it.
 */
export interface CommandPileup {
  readonly count: number
  readonly executable: string
  /**
   * Combined RSS of every member, which is the number that explains the
   * machine's state. No single member's RSS does.
   */
  readonly rssBytes: number
}

/**
 * Executables whose pile is a finding, worst first.
 *
 * A pile qualifies on EITHER axis: at least `minCount` copies, or a combined
 * RSS at or over `maxBytes`. Count catches a chain of small members that no
 * size rung can see; bytes catch a handful of large ones long before the count
 * would. Neither alone is sufficient — 64 copies is 4 GB at 65 MB each and 32
 * GB at 500 MB each.
 *
 * Grouped by resolved executable rather than the full command line, because a
 * spawn chain varies its arguments while the binary stays put.
 */
export function commandPileups(
  procs: readonly ProcessSample[],
  options?:
    | {
        readonly maxBytes?: number | undefined
        readonly minCount?: number | undefined
      }
    | undefined,
): CommandPileup[] {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const minCount = opts.minCount ?? PILEUP_MIN_COUNT
  const maxBytes = opts.maxBytes ?? pileupLimitBytes()
  const groups = new Map<string, { count: number; rssBytes: number }>()
  for (let i = 0, { length } = procs; i < length; i += 1) {
    const proc = procs[i]!
    const executable = executableOf(proc.command)
    if (!executable) {
      continue
    }
    const group = groups.get(executable) ?? { count: 0, rssBytes: 0 }
    group.count += 1
    group.rssBytes += proc.rssBytes
    groups.set(executable, group)
  }
  const out: CommandPileup[] = []
  for (const [executable, group] of groups) {
    // Either axis is enough: many small members, or few large ones. The byte
    // axis still requires MORE THAN ONE member — a single large process is the
    // size rung's business, and that rung waits two samples on purpose before
    // killing. Letting one process qualify as a pile would bypass that wait.
    const overBytes = group.count > 1 && group.rssBytes >= maxBytes
    if (group.count >= minCount || overBytes) {
      out.push({ executable, count: group.count, rssBytes: group.rssBytes })
    }
  }
  out.sort((a, b) => b.count - a.count)
  return out
}

/**
 * The `ps` argument vector both enforcers use.
 *
 * `-A` is every process and `-o` with trailing `=` suppresses headers. macOS
 * and Linux both support this format; Windows does not, and neither enforcer
 * runs there. `command` is last because it is the only field that can contain
 * spaces, so everything before it splits cleanly.
 */
export const PS_SAMPLE_ARGS: readonly string[] = [
  '-A',
  '-o',
  'pid=,ppid=,rss=,pcpu=,etime=,command=',
]

/**
 * Parse the output of `ps` run with {@link PS_SAMPLE_ARGS}.
 *
 * Separate from the spawn so a caller holding the text does not shell out
 * twice, and so the parse unit-tests without a machine to observe. A row that
 * does not parse is skipped rather than guessed at: this feeds kill decisions.
 */
export function parseProcessSamples(stdout: string): ProcessSample[] {
  const rows: ProcessSample[] = []
  const lines = stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!.trim()
    if (!line) {
      continue
    }
    // Five fixed numeric fields, then the command, which keeps its own spaces.
    const parts = line.split(/\s+/)
    if (parts.length < 6) {
      continue
    }
    const pid = Number.parseInt(parts[0]!, 10)
    const ppid = Number.parseInt(parts[1]!, 10)
    const rssKb = Number.parseInt(parts[2]!, 10)
    const pcpu = Number.parseFloat(parts[3]!)
    if (!Number.isFinite(pid) || !Number.isFinite(rssKb)) {
      continue
    }
    rows.push({
      command: parts.slice(5).join(' '),
      elapsedSec: parseEtimeSeconds(parts[4]!),
      pcpu: Number.isFinite(pcpu) ? pcpu : 0,
      pid,
      ppid: Number.isFinite(ppid) ? ppid : 0,
      rssBytes: rssKb * 1024,
    })
  }
  return rows
}

/**
 * Convert a `ps` etime field to seconds.
 *
 * The format is `[[dd-]hh:]mm:ss`, so `05:23` is 323, `1:02:30` is 3750, and
 * `2-04:00:00` is 187200. An unparseable value reads as 0, which makes a
 * caller's elapsed test fail closed and spare the process.
 */
export function parseEtimeSeconds(etime: string): number {
  const { 0: days, 1: clock } = etime.includes('-')
    ? [
        Number.parseInt(etime.slice(0, etime.indexOf('-')), 10),
        etime.slice(etime.indexOf('-') + 1),
      ]
    : [0, etime]
  const parts = clock.split(':').map(part => Number.parseInt(part, 10))
  // `ps` emits at most hh:mm:ss. More segments than that is a value nobody can
  // read, and folding them anyway would invent a huge elapsed time that makes
  // a caller's age test KILL a young process. Zero fails closed and spares it.
  if (parts.length > 3 || parts.some(part => !Number.isFinite(part))) {
    return 0
  }
  let seconds = 0
  for (let i = 0, { length } = parts; i < length; i += 1) {
    seconds = seconds * 60 + parts[i]!
  }
  return (Number.isFinite(days) ? days : 0) * 86_400 + seconds
}

/**
 * The executable a `ps` command line names, without its arguments.
 *
 * The first whitespace-delimited token is the program; everything after it is
 * argv. A path with a space in it is not handled, and that is deliberate: this
 * groups for a count, so a rare mis-group costs one bucket, never a kill.
 */
export function executableOf(command: string): string {
  const trimmed = command.trim()
  if (!trimmed) {
    return ''
  }
  // Splitting on the FIRST space is wrong for a real path: it collapses
  // "/Applications/Google Chrome.app/.../Google Chrome Framework" down to
  // "/Applications/Google", merging every app under that prefix into one
  // bucket. Chrome alone put 52 processes and 7.3 GiB into a single fake
  // group on an idle machine, which the byte rung then read as a runaway.
  //
  // Take the LONGEST leading run of tokens that names something on disk, so a
  // path containing spaces stays whole and an argument never joins it. Falling
  // back to the first token keeps a deleted or renamed binary groupable.
  const tokens = trimmed.split(' ')
  for (let i = tokens.length; i > 1; i -= 1) {
    const candidate = tokens.slice(0, i).join(' ')
    if (existsSync(candidate)) {
      return normalizePath(candidate)
    }
  }
  return normalizePath(tokens[0]!)
}

/**
 * Fraction of total system memory ONE process may hold before the sentinel
 * calls it a runaway.
 *
 * Relative rather than absolute, so the same number is right on a 16 GB laptop
 * and a 128 GB workstation. At 25% four such processes would exhaust the box,
 * so one at the limit is already pathological — no healthy agent process comes
 * near it.
 */
export const RUNAWAY_TOTAL_MEMORY_FRACTION = 0.25

/**
 * Absolute floor for the runaway limit, so a small box does not get a limit so
 * low that ordinary work trips it.
 */
export const RUNAWAY_FLOOR_BYTES = 8 * GIB

/**
 * The RSS at which ONE process counts as a runaway on this machine.
 */
export function runawayLimitBytes(
  options?: { readonly totalBytes?: number | undefined } | undefined,
): number {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const totalBytes = opts.totalBytes ?? os.totalmem()
  return Math.max(
    RUNAWAY_FLOOR_BYTES,
    Math.floor(totalBytes * RUNAWAY_TOTAL_MEMORY_FRACTION),
  )
}
