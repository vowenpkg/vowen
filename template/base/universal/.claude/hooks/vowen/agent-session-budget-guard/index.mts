#!/usr/bin/env node
// PreToolUse hook — agent-session-budget-guard.
//
// Companion sessions are for QUICK CHECKS, not long sessions. A runaway
// multi-hour companion once looped land.mts / cover/run.mts and monopolized
// the shared checkout for a whole session (CLAUDE.md "Codex companion
// sessions are for quick checks").
//
// IDENTITY needs POSITIVE EVIDENCE, in three layers, because two weaker tests
// each shipped and each blocked a legitimate session.
//
// 1. Presence of the marker is not enough. The codex plugin's SessionStart hook
//    exports CODEX_COMPANION_SESSION_ID into EVERY session's env with that
//    session's OWN id, for job tracking, so the primary session sees it too.
//    Treating presence as "companion" blanket-blocked every work tool in a
//    primary session after 60s, even `ls`.
// 2. A FOREIGN id is not enough either. A session's transcript path embeds its
//    own id, so "the id is absent from my transcript path" reads as foreign —
//    but it reads that way BY CONSTRUCTION for any harness whose transcript
//    paths could never contain a Codex id. That blocked OpenCode sessions at
//    the 60-second mark and, per ai-lint-fix/health.mts, made every headless
//    `pnpm run fix` spawn look like an over-budget companion.
// 3. So the marker's owner must also be ABLE TO PARENT this session:
//    COMPANION_HARNESSES pairs each env var with a transcript shape its
//    harness produces. A foreign id inside a transcript that harness cannot
//    have written is inherited environment, not a companion.
//
// Absent or unreadable transcript paths fail OPEN.
//
// On the companion's FIRST tool call the guard stamps a start marker under
// .cache; every later call re-reads it, and once the budget is
// spent every further call blocks with a hand-off message.
//
// Fail-open on any IO error: a guard bug must never block a legitimate
// session.

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { hookRepoRoot, resolveRepoRoot } from '../_shared/repo-root.mts'
import { verdictLine } from '../_shared/verdict.mts'
import { reapStaleCompanions } from './reap.mts'

// A companion "quick check" gets ONE minute of wall clock; past it the
// companion must wrap up and hand off sustained work to a full agent session.
export const BUDGET_MS = 60_000

const STORE = 'socket-codex-session'

export interface BudgetVerdict {
  readonly exceeded: boolean
  readonly minutes: number
}

// Pure decision: has `nowMs - startMs` passed `budgetMs`, and how many whole
// minutes have elapsed, for the message. Negative elapsed clamps to 0.
export function budgetVerdict(
  budgetMs: number,
  nowMs: number,
  startMs: number,
): BudgetVerdict {
  const elapsed = Math.max(0, nowMs - startMs)
  return { exceeded: elapsed > budgetMs, minutes: Math.floor(elapsed / 60_000) }
}

/**
 * A harness that can spawn companion sessions, and how to recognize a session
 * it is able to parent.
 *
 * `ownsTranscript` is the POSITIVE-EVIDENCE half of the identity test. The var
 * lands in the ambient environment and is inherited by anything launched from
 * it, including a session of a completely different harness. Asking only "is
 * this id absent from my transcript path" answers YES by construction for every
 * harness whose transcript paths could never contain the id — so an OpenCode or
 * Cursor session was classified as a runaway Codex companion and had every work
 * tool blocked after 60 seconds.
 */
export interface CompanionHarness {
  readonly envVar: string
  readonly ownsTranscript: (transcriptPath: string) => boolean
}

/**
 * Every harness that exports a companion-session marker. One entry today; the
 * table is the extension point, so adding a harness is a row rather than a new
 * branch in the identity test.
 *
 * Codex companions run inside Claude Code, whose transcripts are `<id>.jsonl`
 * (and `<id>/subagents/…` for its subagents). A session whose transcript is not
 * Claude-shaped cannot be one, whatever it inherited.
 */
// The directory Claude Code keeps its per-project transcripts in. The
// EXTENSION cannot stand in for this: `.jsonl` states a format, JSON Lines, and
// says nothing about who wrote the file. Other harnesses write `.jsonl`
// transcripts too, so matching on it alone claims every one of them.
const CLAUDE_TRANSCRIPT_DIR = '/.claude/projects/'

/**
 * True when the transcript at `transcriptPath` is one Claude Code could have
 * written, and so one a Codex companion could inhabit.
 */
export function isClaudeShapedTranscript(transcriptPath: string): boolean {
  const normalized = normalizePath(transcriptPath)
  return (
    normalized.endsWith('.jsonl') && normalized.includes(CLAUDE_TRANSCRIPT_DIR)
  )
}

export const COMPANION_HARNESSES: readonly CompanionHarness[] = [
  {
    envVar: 'CODEX_COMPANION_SESSION_ID',
    ownsTranscript: isClaudeShapedTranscript,
  },
]

/**
 * The companion session id, or undefined when this session is not one.
 *
 * Three ways to be "not a companion", all fail-open: no marker in the env, a
 * transcript path this hook cannot read, or a session belonging to a harness
 * the marker's owner cannot parent. A fourth is the marker being this session's
 * OWN exported id, which the transcript path contains.
 */
export function companionSessionId(
  env: NodeJS.ProcessEnv,
  transcriptPath: string | undefined,
): string | undefined {
  if (typeof transcriptPath !== 'string' || !transcriptPath) {
    return undefined
  }
  for (let i = 0, { length } = COMPANION_HARNESSES; i < length; i += 1) {
    const harness = COMPANION_HARNESSES[i]!
    const id = env[harness.envVar]
    if (typeof id !== 'string' || !id.length) {
      continue
    }
    if (!harness.ownsTranscript(transcriptPath)) {
      continue
    }
    if (transcriptPath.includes(id)) {
      continue
    }
    return id
  }
  return undefined
}

/**
 * True when this session carries a companion marker at all, regardless of whose
 * it is. The reaper sweep rides on primary sessions, which hold their own
 * exported self-id, so it must run on a signal broader than
 * `companionSessionId`.
 */
export function hasCompanionMarker(env: NodeJS.ProcessEnv): boolean {
  for (let i = 0, { length } = COMPANION_HARNESSES; i < length; i += 1) {
    const id = env[COMPANION_HARNESSES[i]!.envVar]
    if (typeof id === 'string' && id.length > 0) {
      return true
    }
  }
  return false
}

// The marker file holding a companion's first-tool-call timestamp, keyed by the
// companion id, sanitized to a safe filename. Runtime state — never tracked.
// Anchored on the git toplevel: `projectDir` is a raw session cwd, so joining
// the store onto one scatters a `.cache/` per caller — including one inside
// `template/base/universal/`, the cascade payload (see _shared/repo-root.mts).
export function markerFile(projectDir: string, companionId: string): string {
  const safe = companionId.replace(/[^A-Za-z0-9_-]/g, '')
  return path.join(
    resolveRepoRoot(projectDir),
    '.cache',
    'keel',
    STORE,
    `${safe}.json`,
  )
}

/**
 * The clock key for ONE session.
 *
 * The harness id alone is shared by every session that harness spawns, so
 * keying the clock on it hands each new session the previous one's elapsed
 * time and blocks it on its first tool call. The transcript is per-session, so
 * the two together name a single session's clock.
 */
export function sessionClockKey(
  companionId: string,
  transcriptPath: string | undefined,
): string {
  if (typeof transcriptPath !== 'string' || !transcriptPath) {
    return companionId
  }
  return `${companionId}-${path.basename(transcriptPath, path.extname(transcriptPath))}`
}

/**
 * When this session was created, read from its transcript.
 *
 * A session that has already run for a while before its first guarded tool call
 * should be measured from its own birth, not from the moment the guard first
 * saw it. Returns undefined when the transcript cannot be stat'd, which leaves
 * the caller to fall back to now.
 */
export function sessionStartMs(
  transcriptPath: string | undefined,
): number | undefined {
  if (typeof transcriptPath !== 'string' || !transcriptPath) {
    return undefined
  }
  try {
    const { birthtimeMs, mtimeMs } = statSync(transcriptPath)
    if (birthtimeMs > 0) {
      return birthtimeMs
    }
    return mtimeMs > 0 ? mtimeMs : undefined
  } catch {
    return undefined
  }
}

// Read the stamped start timestamp; undefined when missing or unparseable.
export function readStartMs(file: string): number | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      start?: unknown | undefined
    }
    return typeof parsed.start === 'number' ? parsed.start : undefined
  } catch {
    return undefined
  }
}

// Stamp the start timestamp. Fail-open: if it can't be written, the guard simply
// can't enforce this session, never throws into the tool call.
export function stampStartMs(file: string, startMs: number): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ start: startMs }))
  } catch {}
}

// How often the sweep may run. It is throttled on wall clock rather than tied
// to a companion's own tool calls, because the processes it catches belong to
// sessions that STOPPED making tool calls — waiting for a runaway's own session
// to check in is waiting for the thing that already failed to happen.
export const REAP_INTERVAL_MS = 5 * 60_000

// The stamp recording the last sweep, beside the per-companion markers.
export function reapStampFile(projectDir: string): string {
  return path.join(
    resolveRepoRoot(projectDir),
    '.cache',
    'keel',
    STORE,
    'last-reap.json',
  )
}

// Whether enough time has passed since the last sweep. An unstamped store
// sweeps immediately, which is what makes the first call on a fresh machine —
// or after the store is cleared — do something.
export function shouldReap(
  lastMs: number | undefined,
  nowMs: number,
  intervalMs: number,
): boolean {
  return lastMs === undefined || nowMs - lastMs >= intervalMs
}

// Housekeeping riding along on someone else's tool call, so every failure is
// swallowed: this must never be the reason a tool call fails.
function sweepStaleCompanions(projectDir: string, nowMs: number): void {
  try {
    const stamp = reapStampFile(projectDir)
    if (!shouldReap(readStartMs(stamp), nowMs, REAP_INTERVAL_MS)) {
      return
    }
    stampStartMs(stamp, nowMs)
    reapStaleCompanions()
  } catch {}
}

export function check(
  payload: ToolCallPayload,
  // The checkout to store the companion marker in. Defaults to this hook's
  // own, and is a parameter so a test can point it at a scratch checkout.
  projectDir: string = hookRepoRoot(payload.cwd ?? import.meta.url),
): GuardResult {
  if (!hasCompanionMarker(process.env)) {
    return undefined
  }
  // Ahead of the identity test, so a PRIMARY session sweeps too. Only a primary
  // session is reliably still making tool calls, which makes it the one that
  // can clean up after companions that are not.
  sweepStaleCompanions(projectDir, Date.now())
  const companionId = companionSessionId(process.env, payload.transcript_path)
  if (!companionId) {
    return undefined
  }
  const transcriptPath = payload.transcript_path
  const file = markerFile(
    projectDir,
    sessionClockKey(companionId, transcriptPath),
  )
  const now = Date.now()
  const stored = readStartMs(file)
  const start = stored ?? sessionStartMs(transcriptPath)
  if (stored === undefined) {
    stampStartMs(file, start ?? now)
  }
  if (start === undefined) {
    // No transcript to date this session by — the clock starts now.
    return undefined
  }
  const { exceeded, minutes } = budgetVerdict(BUDGET_MS, now, start)
  if (!exceeded) {
    return undefined
  }
  const budgetLabel = `${Math.round(BUDGET_MS / 1000)}s`
  return block(
    [
      verdictLine(
        'block',
        'agent-session-budget-guard',
        `companion ${companionId.slice(0, 8)}… has run ${minutes} min, budget is ${budgetLabel} - long companions monopolize the shared checkout.`,
      ),
      'fix: wrap up; hand sustained work to a full agent session.',
      '',
    ].join('\n'),
  )
}

export const hook = defineHook({
  bypass: ['agent-long-session'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  // The work-tools the settings.json PreToolUse dispatcher matcher covers. A
  // companion doing read-only reconnaissance past the budget is tolerated; it
  // blocks at its first WORK tool call. Match-all would force the dispatcher
  // matcher to `.*`, taxing every tool call in every session.
  matcher: [
    'AskUserQuestion',
    'Bash',
    'Edit',
    'MultiEdit',
    'NotebookEdit',
    'Task',
    'Workflow',
    'Write',
  ],
  type: 'guard',
})

void runHook(hook, import.meta.url)
