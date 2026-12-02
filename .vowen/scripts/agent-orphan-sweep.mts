#!/usr/bin/env node
/*
 * @file `agent:orphan-sweep` — reap abandoned agent session trees.
 *   THE FAILURE SHAPE, MEASURED. A host was driven into memory exhaustion and
 *   hard-reset. The surviving process table explained why, and it was not what
 *   the symptom suggested. Twelve headless Chrome processes were resident, so
 *   "Playwright leaks browsers" was the obvious read — and it was wrong. Every
 *   Chrome had a live `chrome-devtools-mcp` parent, and every MCP server had a
 *   live `claude` parent. Nothing had leaked; every link in the chain was
 *   behaving exactly as designed.
 *   The leak was one level up. Seven `claude` processes were sitting at
 *   `ppid=1` — reparented to launchd because whatever spawned them had died —
 *   with no controlling TTY and 1.7 seconds of CPU across 1h47m of wall time.
 *   Idle, unreachable, and each one holding a full MCP subtree: a
 *   chrome-devtools-mcp, four or five node servers, and a Chrome. Roughly
 *   630 MB per abandoned session, 4.4 GB total, doing nothing.
 *   WHY NOTHING CLEANS ITSELF UP. This is the important part, because it means
 *   no amount of fixing Playwright would have helped. Every layer's liveness
 *   check passes:
 *
 *   - Chrome's client (the MCP server) is alive, so Chrome stays.
 *   - The MCP server's client (claude) holds its stdio pipes open and never sends
 *     EOF, so the server stays.
 *   - claude itself is merely idle, and idle is not an error. No layer can
 *     observe a dead peer, because the dead peer is not any of their peers — it
 *     is the process that spawned the whole tree, and it left without
 *     signalling anyone. Reparenting to init is the ONLY evidence that it
 *     happened, which is why that is the signal this sweeper keys on.
 *     SELECTION. A root is swept when all four hold — a session must look
 *     abandoned by every available measure, not just one:
 *   - its command matches a known agent host,
 *   - `ppid === 1`, so its spawner is gone,
 *   - it has no controlling TTY, so no human is attached,
 *   - it is older than `--min-age` minutes, so a session that just detached and
 *     has not yet re-attached is left alone. Then the root widens to its
 *     descendants, because killing the root alone would orphan the browsers a
 *     second time and lose the memory anyway. SAFETY. Dry-run by default;
 *     `--fix` signals. This script's own ancestor chain is never a candidate
 *     ({@link collectAncestorPids}), so a sweep run from inside an agent
 *     session cannot kill the session running it. TTY-attached sessions are
 *     never candidates at any age. Usage: node
 *     .vowen/scripts/agent-orphan-sweep.mts [--min-age N] [--fix]
 */

import { getScriptArgs } from './process/script-output.mts'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

import { getScriptLogger } from './process/script-output.mts'

import { spawnSync } from './process/child-process.mts'

import { isMainModule } from './process/is-main-module.mts'
import {
  collectAncestorPids,
  collectWithDescendants,
} from './mcp/reset-process.mts'
import { runMain } from './process/main/run.mts'

import type { ProcessRelation } from './mcp/reset-process.mts'
import type { ScriptMeta } from './process/main/run.mts'

export const scriptMeta: ScriptMeta = {
  describe: 'Reap abandoned agent session trees holding memory',
  help: 'Usage: node .vowen/scripts/agent-orphan-sweep.mts [--fix] [--min-age <minutes>] [--json]',
}

const logger = getScriptLogger()

/**
 * Minutes an abandoned tree must have existed before it is swept.
 *
 * Five, derived rather than guessed. Every vowen AI spawn goes through
 * `spawnCli`, whose `DEFAULT_SPAWN_TIMEOUT_MS` is 120 seconds — so a worker
 * still alive at 5 minutes has already outlived its own deadline by 2.5x. The
 * only way that happens is the one this script exists for: the parent died
 * before the timer could fire, taking the timer with it. Waiting longer buys
 * no additional confidence, and costs GB-minutes of a leak that compounds —
 * measured at 10 abandoned sessions and 6.36 GB inside a single session.
 *
 * A session can also be parentless for a legitimate moment — a multiplexer
 * re-attaching, a wrapper exec'ing away — and 5 minutes clears that too.
 */
export const DEFAULT_MIN_AGE_MINUTES = 5

/**
 * Seconds between SIGTERM and SIGKILL, letting a browser flush profile locks.
 */
export const TERM_GRACE_MS = 3000

/**
 * Command signatures for agent hosts — the only processes eligible to be
 * swept as ROOTS. Deliberately narrow: an MCP server or a browser is only ever
 * reaped as somebody's descendant, never on its own account, because a
 * long-running server with a live client is indistinguishable from an
 * abandoned one when examined in isolation.
 */
export const AGENT_HOST_PATTERNS: readonly RegExp[] = [
  // `claude` / `.local/bin/claude`, but never `claude-something-else`.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)claude(?:\s|$)/,
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)opencode2?(?:\s|$)/,
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)codex(?:\s|$)/,
]

// Auth-flow hosts: an abandoned auth login (agent shell killed mid-flow)
// leaves `gh auth login` parentless with a device code nobody will enter.
export const AUTH_FLOW_HOST_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)gh-auth\.mts(?:\s|$)/,
  /(?:^|\/)npm\/auth\/run\.mts(?:\s|$)/,
  /(?:^|\/)gh auth login(?:\s|$)/,
  /(?:^|\/)npm auth login(?:\s|$)/,
]

/**
 * A process row carrying the fields the sweep judges on.
 */
export interface AgentProcessEntry extends ProcessRelation {
  ageMinutes: number
  command: string
  rssMb: number
  tty: string
}

/**
 * Parse `ps` elapsed time (`[[dd-]hh:]mm:ss`) into minutes. macOS `ps` has no
 * `etimes` keyword, so the human format is the only one available and must be
 * parsed rather than read.
 */
export function parseEtimeMinutes(etime: string): number {
  const trimmed = etime.trim()
  if (!trimmed) {
    return 0
  }
  let days = 0
  let rest = trimmed
  const dash = rest.indexOf('-')
  if (dash !== -1) {
    days = Number.parseInt(rest.slice(0, dash), 10) || 0
    rest = rest.slice(dash + 1)
  }
  const parts = rest.split(':').map(p => Number.parseInt(p, 10) || 0)
  // `mm:ss` is the two-part form; `hh:mm:ss` the three-part one.
  const {
    0: hours,
    1: minutes,
    2: seconds,
  } = parts.length === 3
    ? [parts[0]!, parts[1]!, parts[2]!]
    : [0, parts[0] ?? 0, parts[1] ?? 0]
  return days * 1440 + hours * 60 + minutes + seconds / 60
}

/**
 * Parse `ps -Ao pid,ppid,tty,etime,rss,command`. Kept separate from the spawn
 * so selection is testable against captured tables, including tables from a
 * host that is not the one running the test.
 */
export function parseAgentProcessTable(out: string): AgentProcessEntry[] {
  const parsed: AgentProcessEntry[] = []
  // pid, ppid, tty, etime, rss, then the command with its args.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  const rowRegExp = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/
  const lines = out.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const match = lines[i]!.match(rowRegExp)
    if (!match) {
      continue
    }
    parsed.push({
      ageMinutes: parseEtimeMinutes(match[4]!),
      command: match[6]!,
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssMb: Number(match[5]) / 1024,
      tty: match[3]!,
    })
  }
  return parsed
}

/**
 * Whether a command line names an agent host eligible to be a sweep root.
 */
export function isAgentHost(command: string): boolean {
  return AGENT_HOST_PATTERNS.some(re => re.test(command))
}

/**
 * Whether a command line names an abandoned AUTH flow eligible to be a root.
 */
export function isAuthFlowHost(command: string): boolean {
  return AUTH_FLOW_HOST_PATTERNS.some(re => re.test(command))
}

/**
 * Select abandoned agent-session roots. Pure: every input is explicit, so the
 * four-way criterion is testable without arranging a real orphan.
 */
export function selectOrphanRoots(
  entries: readonly AgentProcessEntry[],
  config: { minAgeMinutes: number; protectedPids: ReadonlySet<number> },
): AgentProcessEntry[] {
  const { minAgeMinutes, protectedPids } = {
    __proto__: null,
    ...config,
  } as typeof config
  return entries.filter(
    entry =>
      // Reparented to init: the spawner is gone. This is the load-bearing
      // signal — every other condition only guards against false positives.
      entry.ppid === 1 &&
      // No human attached. A TTY session is never swept, at any age.
      (entry.tty === '-' || entry.tty === '?' || entry.tty === '??') &&
      entry.ageMinutes >= minAgeMinutes &&
      isAgentHost(entry.command) &&
      !protectedPids.has(entry.pid),
  )
}

/**
 * Read the live process table, or an empty list when `ps` is unavailable.
 */
export function readProcessTable(): AgentProcessEntry[] {
  const result = spawnSync('ps', ['-Ao', 'pid,ppid,tty,etime,rss,command'], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    return []
  }
  return parseAgentProcessTable(result.stdout)
}

/**
 * Signal a pid, treating an already-exited process as success.
 */
export function signalPid(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal)
    return true
  } catch {
    // ESRCH: already gone, which is the outcome we wanted.
    return false
  }
}

export interface SweepPlan {
  roots: AgentProcessEntry[]
  treePids: Set<number>
  reclaimedMb: number
}

export interface AuthFlowReapResult {
  readonly reaped: number
  readonly commands: readonly string[]
}

export async function reapAbandonedAuthFlows(
  options?: { minAgeMinutes?: number | undefined } | undefined,
): Promise<AuthFlowReapResult> {
  const opts = { __proto__: null, ...options } as typeof options
  const minAgeMinutes = opts?.minAgeMinutes ?? DEFAULT_MIN_AGE_MINUTES
  const entries = readProcessTable()
  const protectedPids = collectAncestorPids(entries, process.pid)
  const roots = selectOrphanRoots(entries, { minAgeMinutes, protectedPids })
  const authRoots = roots.filter(root => isAuthFlowHost(root.command))
  if (authRoots.length === 0) {
    return { commands: [], reaped: 0 }
  }
  const treePids = collectWithDescendants(
    entries,
    new Set(authRoots.map(root => root.pid)),
  )
  for (const pid of protectedPids) {
    treePids.delete(pid)
  }
  const commands = authRoots.map(root => root.command.slice(0, 80))
  for (const pid of treePids) {
    signalPid(pid, 'SIGTERM')
  }
  await sleep(TERM_GRACE_MS)
  for (const pid of treePids) {
    signalPid(pid, 'SIGKILL')
  }
  return { commands, reaped: treePids.size }
}

/**
 * Build the sweep plan: roots, their full descendant trees, and the total.
 */
export function planSweep(
  entries: readonly AgentProcessEntry[],
  minAgeMinutes: number,
  selfPid: number,
): SweepPlan {
  const protectedPids = collectAncestorPids(entries, selfPid)
  const roots = selectOrphanRoots(entries, { minAgeMinutes, protectedPids })
  const treePids = collectWithDescendants(
    entries,
    new Set(roots.map(r => r.pid)),
  )
  // Never let the sweep reach its own chain, even via a descendant edge.
  for (const pid of protectedPids) {
    treePids.delete(pid)
  }
  const byPid = new Map(entries.map(e => [e.pid, e]))
  let reclaimedMb = 0
  for (const pid of treePids) {
    reclaimedMb += byPid.get(pid)?.rssMb ?? 0
  }
  return { reclaimedMb, roots, treePids }
}

export async function main(): Promise<void> {
  const argv = getScriptArgs()
  const fix = argv.includes('--fix')
  const minAgeAt = argv.indexOf('--min-age')
  const minAgeMinutes =
    minAgeAt === -1
      ? DEFAULT_MIN_AGE_MINUTES
      : Number.parseInt(argv[minAgeAt + 1] ?? '', 10) || DEFAULT_MIN_AGE_MINUTES

  const entries = readProcessTable()
  if (!entries.length) {
    logger.warn('agent-orphan-sweep: no process table available; nothing done.')
    return
  }
  const plan = planSweep(entries, minAgeMinutes, process.pid)
  if (!plan.roots.length) {
    logger.success(
      `agent-orphan-sweep: no abandoned agent sessions older than ${minAgeMinutes}m.`,
    )
    return
  }
  for (const root of plan.roots) {
    logger.log(
      `  orphan pid=${root.pid} age=${Math.round(root.ageMinutes)}m ` +
        `${root.rssMb.toFixed(0)}MB  ${root.command.slice(0, 60)}`,
    )
  }
  const summary =
    `${plan.roots.length} abandoned session(s), ` +
    `${plan.treePids.size} process(es), ` +
    `${(plan.reclaimedMb / 1024).toFixed(2)} GB`
  if (!fix) {
    logger.warn(
      `agent-orphan-sweep: would reclaim ${summary} — rerun with --fix.`,
    )
    return
  }
  for (const pid of plan.treePids) {
    signalPid(pid, 'SIGTERM')
  }
  await sleep(TERM_GRACE_MS)
  let survivors = 0
  for (const pid of plan.treePids) {
    if (signalPid(pid, 'SIGKILL')) {
      survivors += 1
    }
  }
  logger.success(
    `agent-orphan-sweep: reclaimed ${summary}` +
      (survivors ? ` (${survivors} needed SIGKILL).` : '.'),
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Reap abandoned agent session trees reparented to init.',
  help:
    'Usage: node .vowen/scripts/agent-orphan-sweep.mts [--min-age N] [--fix]\n' +
    '\n' +
    `  --min-age N  Minutes a tree must have existed (default ${DEFAULT_MIN_AGE_MINUTES}).\n` +
    '  --fix        Signal the trees. Without it, the sweep only reports.',
  json: 'result',
  intents: [
    'clean stale subagents or orphan processes',
    'reap orphan agent processes',
    'sweep stale subagents',
    'clean orphan processes',
  ],
}

if (isMainModule(import.meta.url)) {
  // Wrapped: the CJS bundle target has no top-level await.
  void (async () => {
    await runMain(() => main(), SCRIPT_META)
  })()
}
