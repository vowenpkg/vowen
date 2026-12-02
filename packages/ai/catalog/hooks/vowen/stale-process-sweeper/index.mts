#!/usr/bin/env node
// Claude Code Stop hook — stale-process-sweeper.
//
// Fires at turn-end. Finds Node test/build worker processes that the
// session left behind (test runner crashed mid-run, hook timed out,
// user interrupted `Bash`, etc.) and kills them so they don't pile up
// across turns and exhaust system memory.
//
// What's swept:
//   - vitest workers (`vitest/dist/workers/forks` and the threads pool)
//   - vitest itself (orphan parent runners that survived a SIGINT)
//   - tsgo / tsc type-check daemons
//   - type-coverage workers
//   - esbuild service processes
//   - Vowen Firewall wrappers (`~/.vowen/_vowen/bin/sfw`) — each pnpm /
//     yarn invocation goes through one, and the wrapper sometimes
//     outlives its pnpm child. On a busy day this can pile up to
//     hundreds of orphans holding ~200MB RSS each (20+GB total).
//     Only orphans are reaped, parent dead or init — live-parent
//     wrappers might be tied to an in-progress install.
//
// What's NOT swept:
//   - Anything spawned by a still-living shell (PPID alive)
//   - Anything matching the user's editors / IDEs / terminals
//   - The Claude Code process itself
//
// The hook is fast (one `ps` call + a few regex matches + a couple of
// `kill -0` probes) and silent on the happy path. It only writes to
// stderr when it actually killed something — that's a useful signal.
//
// Stop hooks receive JSON on stdin (we don't read it; the body
// shape is irrelevant to our work) and exit code is advisory.

import { spawnSync } from '../_shared/child-process.mts'
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveActiveRunDir } from '../../../../../../.vowen/scripts/paths.mts'
import process from 'node:process'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
// The never-kill list and the RSS thresholds live in ONE place —
// .vowen/scripts/process/memory/runaway.mts — because two enforcers read them:
// this turn-end sweeper, which reaps orphan PILES, and the balancer's
// memory-sentinel, which takes out a single live RUNAWAY from outside the
// harness. Re-exported so this module's own consumers and tests keep importing
// it from here.
import {
  isSessionCriticalDaemon,
  KIB,
  MIB,
  parseEtimeSeconds,
  parseProcessSamples,
  PS_SAMPLE_ARGS,
  SESSION_CRITICAL_PATTERNS,
  STUCK_MIN_RSS_KB,
  SWARM_MIN_COUNT,
  SWARM_MIN_RSS_KB,
} from '../../../../../../.vowen/scripts/process/memory/runaway.mts'
import type { ProcessSample } from '../../../../../../.vowen/scripts/process/memory/runaway.mts'

// Process-name patterns that indicate a stale test/build worker.
// Must be specific enough that real user processes (a normal `node`
// invocation, an editor's language server) don't match.
const STALE_PATTERNS: Array<{ name: string; rx: RegExp }> = [
  // Vitest worker pools — both `forks` (process-per-worker) and the
  // path the threads pool uses when isolation is requested. The
  // canonical leak: Vitest spawns N workers, parent crashes/SIGINTs,
  // workers stay alive holding 80–100MB each.
  {
    name: 'vitest-worker',
    rx: /vitest\/dist\/workers\/(?:forks|threads)/,
  },
  // Vitest parent runner that survived its own children's exit.
  // Matches both shapes:
  //   - `node ... vitest/dist/cli ... run`, older entry point
  //   - `node ... vitest/dist/node.mjs ... run`, alternate entry point
  //   - `node node_modules/.bin/../vitest/vitest.mjs run` (current shape
  //     spawned by `pnpm test` / `vitest run`)
  {
    name: 'vitest-runner',
    rx: /vitest\/(?:dist\/(?:cli|node)\.[mc]?js|vitest\.[mc]?js)\b/,
  },
  // tsgo / tsc daemons. `tsgo` is the new Go-based type checker;
  // `tsc --watch` daemons can also linger.
  //
  // The pattern must match the REAL argv, not the name people say. A pinned
  // typescript ships its checker at
  // `typescript-<platform>-<arch>/lib/tsc`, so a `\btsgo\b` pattern matched
  // 0 of the 28 tsc processes in the pre-push stampede. Both spellings are
  // listed, and `lib/tsc` is anchored on the path segment so an ordinary
  // file named `tsc.ts` in someone's source tree is not a match.
  {
    name: 'tsgo',
    rx: /\btsgo\b|\/lib\/tsc(?:\.js)?(?:\s|$)/,
  },
  // type-coverage runs as a separate process and sometimes outlives
  // its CI step.
  {
    name: 'type-coverage',
    rx: /type-coverage\/bin\/type-coverage/,
  },
  // A --remote poll pins one SHA, so a newer push strands it watching
  // a superseded commit while it keeps spending the shared GitHub API quota.
  {
    name: 'ci-gates-verify-remote',
    rx: /ci\/gates\/run\.mts(?:\s.*)?\s--remote(?:\s|$)/,
  },
  // esbuild's daemon service helper.
  {
    name: 'esbuild-service',
    rx: /esbuild\/(?:bin|lib)\/.*\bservice\b/,
  },
  // Vowen Firewall command wrappers. Deployment layouts seen in the wild:
  //   - ~/.vowen/_vowen/rack/sfw/<version>-<flavor>/sfw — current: the
  //     readable rack path both installers expose (real binary for
  //     setup-tools, a symlink to the _dlx store for install-sfw); the
  //     `-free`/`-enterprise` flavor tail is why the version class allows `-`.
  //   - ~/.vowen/_dlx/<hash>/sfw — dlxBinary store, the real binary behind
  //     the rack symlink.
  //   - ~/.vowen/sfw/bin/sfw[-<version>], legacy versioned install.
  //   - ~/.vowen/_vowen/sfw-stable/sfw, legacy shim exec target.
  //   - ~/.vowen/_vowen/bin/sfw[-<version>], legacy dev install.
  //   - ${RUNNER_TEMP}/sfw-bin/sfw[.exe], CI runner install.
  // The `.vowen/…` path segment is the invariant; the OS home-directory
  // prefix (macOS vs Linux) is not.
  //
  // Orphan-only (the parent-alive branch in sweep() skips these) — a
  // live-parent sfw is likely a mid-flight pnpm/yarn install. Incident
  // 2026-06-02: the regex only matched `sfw/bin`, so the shims' real exec
  // target (`_vowen/sfw-stable/sfw`) leaked 44 orphaned probes over
  // ~7h before a manual reap. Keep in sync with ~/.vowen/sfw/shims/.
  {
    name: 'sfw-wrapper',
    // Matches any of the deployment paths above, with an optional
    // `-<version>` suffix and optional `.exe` (Windows), stopping at a word
    // boundary so `sfwfoo` doesn't match. The OS home-directory prefix is
    // intentionally not anchored — only the `.vowen/…` segment is.
    // listProcesses() swaps `\` → `/` first, so this `/`-only pattern also
    // matches a future Windows process source. Negative cases: a plain
    // `/Library/pnpm/pnpm` (no sfw wrapper) and editors/IDEs never match.
    rx: /(?:\.vowen\/(?:_dlx\/[0-9a-f]+|_vowen\/(?:bin|rack\/sfw\/[\w.-]+|sfw-stable)|sfw\/bin)|sfw-bin)\/sfw(?:-[\w.]+)?(?:\.exe)?\b/,
  },
]

// Orphaned AI-agent processes — only swept in --all (explicit "kill
// everything") mode, AND only when orphaned (the sweep loop still
// requires reason 'forced' which --all only assigns; live-parented
// agents are never matched here because these patterns are consulted
// solely under --all and even then the orphan check is what makes them
// safe to kill). These are NEVER consulted by the Stop-hook default —
// reaping a sibling Claude/Codex session mid-turn would be catastrophic.
// Observed real leaks (12–19 days old, PPID 1) that motivated this:
//   - `claude doctor` invocations that detached and never exited
//   - codex-plugin app-server brokers + `codex app-server` children from
//     codex-plugin-test temp dirs that outlived their test run
//   - `bash -c … until [ -f …/tasks/<id>.output.exitcode ]; do sleep`
//     background-task pollers waiting on an exitcode file that never lands
const AGENT_PATTERNS: Array<{ name: string; rx: RegExp }> = [
  // Codex app-server + its broker, the noisiest leaker observed.
  {
    name: 'codex-app-server',
    rx: /\bcodex\b.*\bapp-server\b|app-server-broker\.[mc]?js\b/,
  },
  // `claude doctor` / other detached claude CLI invocations. Anchored on
  // a `claude` arg followed by a subcommand so it can't match an
  // arbitrary path containing "claude" (e.g. a project dir).
  {
    name: 'claude-cli',
    rx: /(?:^|\/|\s)claude\s+(?:doctor|mcp|migrate-installer|update)\b/,
  },
  // Orphaned Claude background-task pollers: a bash loop waiting on a
  // task .output.exitcode sentinel that will never appear once the
  // session that spawned it is gone.
  {
    name: 'claude-task-poller',
    rx: /tasks\/[A-Za-z0-9]+\.output\.exitcode\b/,
  },
]

// A bare `export ... from` does NOT bind the name locally, so the guard call
// below could not resolve it and the sweeper lost its only protection for a
// session-critical daemon. Import it, then re-export.
export { isSessionCriticalDaemon, parseEtimeSeconds, SESSION_CRITICAL_PATTERNS }

export function listProcesses(): ProcessSample[] {
  // -A: all processes, -o: custom format, no truncation. macOS + Linux
  // both support `pcpu` (instantaneous CPU%) and `etime`, elapsed time.
  // Windows isn't supported, Stop hook is unix-only in practice.
  const result = spawnSync('ps', [...PS_SAMPLE_ARGS], {})
  if (result.status !== 0 || !result.stdout) {
    return []
  }
  return parseProcessSamples(String(result.stdout))
}

export function isAlive(pid: number): boolean {
  if (pid <= 1) {
    // PID 0 / 1 are the kernel / init — if our parent is one of those,
    // we're definitely an orphan, but `kill -0 1` would mislead.
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Active-run markers — pidfiles under
// ~/.claude/hooks/stale-process-sweeper/active-runs/, one `<pid>` file per
// long-running vowen command, coverage, full builds, that declares its
// worker tree healthy-on-purpose. Writer + contract:
// .vowen/scripts/process/active-run-marker.mts, keep in lockstep. Only the
// STUCK branch consults this — orphan reaping is unaffected.
export function readActiveRunPids(homeDir?: string | undefined): Set<number> {
  const dir = resolveActiveRunDir(homeDir ?? os.homedir())
  const pids = new Set<number>()
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return pids
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const pid = Number(entry)
    if (Number.isFinite(pid) && isAlive(pid)) {
      pids.add(pid)
    }
  }
  return pids
}

// True when `pid`'s ancestor chain, via the captured ps snapshot, reaches
// any of `ancestors`. Bounded hops guard against ppid cycles in a torn
// snapshot.
// Append one line per kill to ~/.claude/hooks/stale-process-sweeper/kills.log
// — the auditable receipt. Sweeper stderr is only visible to the session
// whose Stop hook ran the sweep; a cross-session kill (2026-07-11: cover-run
// wrappers repeatedly SIGKILLed with no attributable killer) is invisible
// without a shared log. Best-effort: a logging failure never blocks the sweep.
export function recordKillReceipt(
  row: ProcessSample,
  name: string,
  reason: SweepReason,
  signal: string,
): void {
  try {
    const dir = path.join(
      os.homedir(),
      '.claude',
      'hooks',
      'stale-process-sweeper',
    )
    mkdirSync(dir, { recursive: true })
    appendFileSync(
      path.join(dir, 'kills.log'),
      `${new Date().toISOString()} sweeper-pid=${process.pid} ppid=${process.ppid} ${signal} pid=${row.pid} name=${name} reason=${reason} rssMb=${Math.round(row.rssBytes / MIB)} cmd=${row.command.slice(0, 160)}\n`,
    )
  } catch {
    // Receipt is diagnostics, never load-bearing.
  }
}

// Collect every ancestor pid of every live registered run: the wrapper
// chain ABOVE a cover run (sfw shim → pnpm → cover/run.mts) is as load-bearing
// as its worker subtree below, but descendant checks never cover it — a
// forced sweep during a coverage run repeatedly SIGKILLed the run's own
// sfw wrapper (receipts 2026-07-12, runs 7–11). Killing an ancestor
// orphans the run mid-flight; spare the whole chain while the marker is
// live.
export function collectMarkerAncestors(
  rows: ProcessSample[],
  markerPids: Set<number>,
): Set<number> {
  const ancestors = new Set<number>()
  if (markerPids.size === 0) {
    return ancestors
  }
  const parentOf = new Map<number, number>()
  for (let i = 0, { length } = rows; i < length; i += 1) {
    const row = rows[i]!
    parentOf.set(row.pid, row.ppid)
  }
  for (const marker of markerPids) {
    let current = parentOf.get(marker)
    for (
      let hops = 0;
      hops < 25 && current !== undefined && current > 1;
      hops += 1
    ) {
      ancestors.add(current)
      current = parentOf.get(current)
    }
  }
  return ancestors
}

export function isDescendantOf(
  rows: ProcessSample[],
  pid: number,
  ancestors: Set<number>,
): boolean {
  if (ancestors.size === 0) {
    return false
  }
  const parentOf = new Map<number, number>()
  for (let i = 0, { length } = rows; i < length; i += 1) {
    const row = rows[i]!
    parentOf.set(row.pid, row.ppid)
  }
  let current: number | undefined = pid
  for (let hops = 0; hops < 25 && current !== undefined; hops += 1) {
    if (ancestors.has(current)) {
      return true
    }
    current = parentOf.get(current)
  }
  return false
}

// Three consecutive processes matching the SAME pattern is a recursion,
// not legitimate nesting: the wrapper exec'd a binary that is itself the
// wrapper, so it re-enters forever. Two levels can be legitimate (a shim
// spawning the real binary behind it), which is why the grandparent has to
// match too. Incident 2026-08-28: `sfw ~/.vowen/_vowen/bin/yarn
// --version` self-recursed past 400 processes in minutes, and every link
// had a LIVE parent, so the orphan rule spared all of them.
const SELF_NEST_DEPTH = 3

export function isSelfNested(
  rows: ProcessSample[],
  row: ProcessSample,
): boolean {
  const name = classify(row)
  if (name === undefined) {
    return false
  }
  const rowByPid = new Map<number, ProcessSample>()
  for (let i = 0, { length } = rows; i < length; i += 1) {
    const candidate = rows[i]!
    rowByPid.set(candidate.pid, candidate)
  }
  let current = row
  for (let depth = 1; depth < SELF_NEST_DEPTH; depth += 1) {
    const parent = rowByPid.get(current.ppid)
    if (parent === undefined || classify(parent) !== name) {
      return false
    }
    current = parent
  }
  return true
}

export function classify(row: ProcessSample): string | undefined {
  for (const { name, rx } of STALE_PATTERNS) {
    if (rx.test(row.command)) {
      return name
    }
  }
  return undefined
}

// Match orphaned AI-agent processes (AGENT_PATTERNS). Kept separate from
// classify() so the Stop-hook default never even considers these — only
// the explicit --all sweep calls it, and only kills the matches that are
// also orphaned. Returns the pattern name or undefined.
export function classifyAgent(row: ProcessSample): string | undefined {
  for (const { name, rx } of AGENT_PATTERNS) {
    if (rx.test(row.command)) {
      return name
    }
  }
  return undefined
}

// Two reasons a matched worker should be reaped:
//  1. ORPHAN — parent is gone or is init (PID 1). Classic case: vitest
//     SIGINT'd, parent exited, workers re-parented to init.
//  2. STUCK — parent is alive but the worker has been running for a
//     long time, holding lots of memory, and burning CPU. Classic case:
//     vitest run timed out from inside Claude Code; the parent CLI
//     process is technically alive but unproductive, and its workers
//     spin forever consuming gigabytes. We sweep these even though the
//     parent's still around.
//
// Stuck-worker thresholds — conservative on purpose. A real, productive
// worker doesn't simultaneously hit all three: 5+ minutes of wallclock
// AND >50% CPU sustained AND >500MB RSS. Healthy parallel test runs
// finish well under 5 minutes per worker; CI workers that legitimately
// take longer don't run inside Claude Code's hook environment anyway.
const STUCK_MIN_ELAPSED_SEC = 300
const STUCK_MIN_PCPU = 50

// The RSS floors live with the never-kill list in
// .vowen/scripts/process/memory/runaway.mts, so this sweeper and the balancer's
// out-of-harness memory-sentinel are held to the same numbers. Re-exported
// below for this module's existing consumers and tests.
export { STUCK_MIN_RSS_KB, SWARM_MIN_COUNT, SWARM_MIN_RSS_KB }

/**
 * How many live processes each worker classification currently has.
 *
 * Counted once for the whole sweep rather than per row, so the decision for
 * every member of a swarm reads the same total.
 */
export function classificationCounts(
  names: ReadonlyArray<string | undefined>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]
    if (name !== undefined) {
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return counts
}

/**
 * The resident floor a stuck worker must clear, given how many siblings of
 * its own classification are live.
 *
 * Below the swarm threshold this is the per-process floor, which asks whether
 * one worker looks sick. At or above it the pile is the finding, so the floor
 * drops to the aggregate one.
 */
export function stuckRssFloorKb(sameClassificationCount: number): number {
  return sameClassificationCount >= SWARM_MIN_COUNT
    ? SWARM_MIN_RSS_KB
    : STUCK_MIN_RSS_KB
}

export interface SweepOptions {
  // When true, kill EVERY classified process regardless of parent
  // liveness or the stuck-worker thresholds, with SIGKILL. This is the
  // explicit "stop all background processing" mode (the `kill` run
  // target / `--all` flag), NOT the conservative Stop-hook default which
  // spares healthy live-parent work.
  all?: boolean | undefined
  // Injected for tests: forwarded to readActiveRunPids() so specs can register
  // fake active-run markers without touching the real home directory.
  homeDir?: string | undefined
}

export type SweepReason = 'orphan' | 'self-nested' | 'stuck' | 'forced'

interface RowClassification {
  readonly agentName: string | undefined
  readonly name: string
  readonly workerName: string | undefined
}

// The snapshot-wide facts every row decision reads. Gathered once per sweep so
// each row is judged against the same totals.
interface SweepSnapshot {
  readonly activeRunPids: Set<number>
  readonly all: boolean
  readonly markerAncestors: Set<number>
  readonly rows: ProcessSample[]
  readonly swarmCounts: ReadonlyMap<string, number>
}

// One row, its orphan status (resolved once — it costs a `kill -0` probe), and
// the snapshot it is judged against.
interface RowDecisionConfig {
  readonly isOrphan: boolean
  readonly row: ProcessSample
  readonly snapshot: SweepSnapshot
}

interface SweepReasonConfig extends RowDecisionConfig {
  readonly classification: RowClassification
}

/**
 * Name a row by what it is, or `undefined` when it is neither a build/test
 * worker nor a sweepable agent.
 *
 * Build/test workers (STALE_PATTERNS) are the always-on set. AI-agent
 * processes (AGENT_PATTERNS) only count in `--all`, and only when orphaned: a
 * live-parented agent is a real session, never killed even in `--all`.
 */
function classifySweepRow(
  config: RowDecisionConfig,
): RowClassification | undefined {
  const { isOrphan, row, snapshot } = config
  const workerName = classify(row)
  const agentName = snapshot.all && isOrphan ? classifyAgent(row) : undefined
  const name = workerName ?? agentName
  if (!name) {
    return undefined
  }
  return { agentName, name, workerName }
}

/**
 * True when a matched worker has a live parent but is hung: long elapsed time.
 *
 * - Spinning CPU + memory over the floor its swarm size sets. This is the
 *   user-reported case where vitest workers hung at 100% CPU / 1+GB RSS while
 *   their parent CLI was technically alive. A live registered run's tree is
 *   exempt.
 */
function isStuckWorkerRow(config: {
  readonly row: ProcessSample
  readonly snapshot: SweepSnapshot
  readonly workerName: string | undefined
}): boolean {
  const { row, snapshot, workerName } = config
  return (
    row.elapsedSec >= STUCK_MIN_ELAPSED_SEC &&
    row.pcpu >= STUCK_MIN_PCPU &&
    row.rssBytes / KIB >=
      stuckRssFloorKb(
        workerName === undefined
          ? 0
          : (snapshot.swarmCounts.get(workerName) ?? 0),
      ) &&
    !isDescendantOf(snapshot.rows, row.pid, snapshot.activeRunPids)
  )
}

/**
 * Why this row gets reaped, or `'skip'` when it is matched but spared.
 *
 * Ancestors of a live registered run (the sfw/pnpm wrapper chain above it) are
 * spared in EVERY mode — killing one orphans the run. So are descendants of
 * one: the marker is another session's "please don't", and a coverage baseline
 * in flight is coordinated work, not background garbage. Two cover runs died
 * to cross-session SIGKILLs on 2026-07-11, which is why the marker holds even
 * under `--all`.
 */
function sweepReasonForRow(config: SweepReasonConfig): SweepReason | 'skip' {
  const { classification, isOrphan, row, snapshot } = config
  const { agentName, workerName } = classification
  const { activeRunPids, all, markerAncestors, rows } = snapshot
  if (markerAncestors.has(row.pid)) {
    return 'skip'
  }
  // Orphaned agent matched only by AGENT_PATTERNS (already orphan-gated by
  // classifySweepRow). Always 'forced' — we only got here under --all.
  if (agentName !== undefined && workerName === undefined) {
    return 'forced'
  }
  // Reaped in EVERY mode, live parent or not: the parent is the same wrapper,
  // so "the parent is alive" only means the recursion has not reached this
  // link's turn to spawn yet.
  if (isSelfNested(rows, row)) {
    return 'self-nested'
  }
  // Explicit kill-everything: any build/test worker qualifies, including
  // healthy live-parent work the Stop hook would spare.
  if (all) {
    return isDescendantOf(rows, row.pid, activeRunPids) ? 'skip' : 'forced'
  }
  // When an intermediate ancestor dies (e.g. the pnpm wrapper above a cover
  // run), the run's healthy workers re-parent and would otherwise be reaped as
  // orphans mid-run. readActiveRunPids() is pid-live-gated, so the exemption
  // expires with the run.
  if (isOrphan) {
    return isDescendantOf(rows, row.pid, activeRunPids) ? 'skip' : 'orphan'
  }
  if (isStuckWorkerRow({ row, snapshot, workerName })) {
    return 'stuck'
  }
  return 'skip'
}

export function sweep(options?: SweepOptions | undefined): {
  killed: Array<{
    name: string
    pid: number
    reason: SweepReason
    rssMb: number
  }>
  skipped: number
} {
  const opts = { __proto__: null, ...options } as typeof options
  const all = opts?.all === true
  const rows = listProcesses()
  // Healthy long-running work (coverage) registers itself; its descendants
  // are exempt from the STUCK heuristic only. Incident: three cover runs
  // SIGKILLed at ~15min with flat RSS because hot coverage workers matched
  // the stuck signature exactly.
  const activeRunPids = readActiveRunPids(opts?.homeDir)
  const markerAncestors = collectMarkerAncestors(rows, activeRunPids)
  const myPid = process.pid
  const myPpid = process.ppid
  const killed: Array<{
    name: string
    pid: number
    reason: SweepReason
    rssMb: number
  }> = []
  let skipped = 0

  // Counted up front so every member of a swarm is judged against the same
  // total, rather than each row seeing a number that shifts as the loop
  // reaps its siblings.
  const swarmCounts = classificationCounts(rows.map(r => classify(r)))
  const snapshot: SweepSnapshot = {
    activeRunPids,
    all,
    markerAncestors,
    rows,
    swarmCounts,
  }

  for (let i = 0, { length } = rows; i < length; i += 1) {
    const row = rows[i]!
    // Never touch ourselves or our parent, Claude Code.
    if (row.pid === myPid || row.pid === myPpid) {
      continue
    }
    // Never touch a session-critical daemon (e.g. the headroom
    // proxy), even in --all — see SESSION_CRITICAL_PATTERNS.
    if (isSessionCriticalDaemon(row.command)) {
      continue
    }
    const isOrphan = row.ppid === 1 || !isAlive(row.ppid)
    const classification = classifySweepRow({ isOrphan, row, snapshot })
    if (!classification) {
      continue
    }
    const reason = sweepReasonForRow({
      classification,
      isOrphan,
      row,
      snapshot,
    })
    if (reason === 'skip') {
      skipped += 1
      continue
    }
    const { name } = classification
    try {
      // Stop-hook default sends SIGTERM (graceful — let the worker flush;
      // next turn's sweep SIGKILLs any straggler). --all sends SIGKILL
      // outright: it's an explicit "kill everything now" and shouldn't
      // depend on a follow-up sweep to finish the job.
      process.kill(row.pid, all ? 'SIGKILL' : 'SIGTERM')
      killed.push({
        name,
        pid: row.pid,
        reason,
        rssMb: Math.round(row.rssBytes / MIB),
      })
      recordKillReceipt(row, name, reason, all ? 'SIGKILL' : 'SIGTERM')
    } catch {
      // Already gone, or we lack permission — nothing to do.
    }
  }
  return { killed, skipped }
}

// Format the killed-worker list into one report line, or undefined when
// there's nothing to say, a silent no-op sweep on the Stop-hook path. In
// explicit `--all` mode a no-op still reports so the operator isn't left
// wondering whether anything ran.
export function buildSweepReport(
  result: ReturnType<typeof sweep>,
  config: { all: boolean },
): string | undefined {
  const cfg = { __proto__: null, ...config } as { all: boolean }
  if (result.killed.length > 0) {
    const totalMb = result.killed.reduce((sum, k) => sum + k.rssMb, 0)
    const breakdown = result.killed
      .map(k => `${k.name}=${k.pid}(${k.rssMb}MB,${k.reason})`)
      .join(', ')
    return (
      `[stale-process-sweeper] reaped ${result.killed.length} stale ` +
      `worker(s), ~${totalMb}MB freed: ${breakdown}`
    )
  }
  if (cfg.all) {
    return '[stale-process-sweeper] nothing to reap'
  }
  return undefined
}

export const hook = defineHook({
  check: () => {
    let result: ReturnType<typeof sweep>
    try {
      result = sweep()
    } catch (e) {
      // Hooks must never crash an agent turn — surface the error, allow.
      return notify(
        `stale-process-sweeper: unexpected error: ${(e as Error).message}`,
      )
    }
    const report = buildSweepReport(result, { all: false })
    return report === undefined ? undefined : notify(report)
  },
  event: 'Stop',
  type: 'nudge',
})

/* c8 ignore start - runSweep drives the explicit-CLI path: real sweep(), only reachable when run directly */
export function runSweep(options?: SweepOptions | undefined): void {
  const opts = { __proto__: null, ...options } as typeof options
  let result: ReturnType<typeof sweep>
  try {
    result = sweep(options)
  } catch (e) {
    // A sweep bug must never crash the operator's terminal — surface the
    // error, then let the (synchronous) process exit 0 on its own.
    process.stderr.write(
      `[stale-process-sweeper] unexpected error: ${(e as Error).message}\n`,
    )
    return
  }
  const report = buildSweepReport(result, { all: opts?.all === true })
  if (report !== undefined) {
    process.stderr.write(report + '\n')
  }
}
/* c8 ignore stop */

// Explicit "kill everything now" operator mode (documented in the README):
//   node .claude/hooks/vowen/stale-process-sweeper/index.mts --all
// Run directly, NOT via the dispatcher, so it drives runSweep straight through
// with SIGKILL. The dispatcher never passes `--all`, so the else branch runs
// the Stop-hook check via runHook, a no-op on bundle import.
if (process.argv.includes('--all') || process.argv.includes('--force')) {
  runSweep({ all: true })
} else {
  void runHook(hook, import.meta.url)
}
