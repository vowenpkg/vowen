#!/usr/bin/env node
/*
 * @file Claude Code PreToolUse hook — stale-log-read-nudge.
 *
 *   Nudges when a command hunts for failures inside a `.log` file older than
 *   the staleness bar.
 *
 *   A batch run's log is a photograph. In a checkout other actors write to it
 *   is stale the moment it prints: a lint or type failure captured there may
 *   describe a mid-write state that no longer exists.
 *
 *   Measured: four times in one session, a failure read from a full-run log
 *   sent an agent to "fix" code that already passed. Each time, re-running the
 *   ONE file reported green. The waste is not the reading - it is the edit
 *   that follows, which lands a change nothing asked for and can break what
 *   was already correct.
 *
 *   Deliberately narrow. Reading a log is normal and fires nothing. The nudge
 *   needs all three: a `.log` path, a failure-hunting word, and an mtime past
 *   the bar. A log written seconds ago is the common case and stays silent.
 *
 *   A nudge, never a guard: the log may well be current, and the reader is
 *   better placed than a timestamp to judge. It costs one line to say so.
 *
 *   Exit codes: 0 - always.
 */

import { statSync } from 'node:fs'

import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'

/**
 * How old a log may be before its failures stop counting as evidence. Two
 * minutes is long enough that reading a log you just wrote never fires, and
 * short enough that a concurrent write has plausibly landed inside it.
 */
export const STALE_AFTER_MS = 120_000

// require-regex-comment: a token ending in `.log`, delimited by whitespace, a
// quote, or a redirect character, which covers a bare path, a quoted one, and
// a redirect target.
const LOG_PATH_RE = /(?:^|[\s'"<>|])([^\s'"<>|]+\.log)/g

// require-regex-comment: the words a failure hunt uses, on word boundaries so
// `errorMessage` in a filename does not match, plus the two glyphs the vowen
// runners print for a failed stage.
const FAILURE_HUNT_RE = /\b(?:error|errors|fail|failed|failures)\b|✖|×/i

/**
 * Every `.log` path the command names.
 */
export function logPathsIn(command: string): string[] {
  const found: string[] = []
  LOG_PATH_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LOG_PATH_RE.exec(command)) !== null) {
    found.push(match[1]!)
  }
  return found
}

/**
 * Whether the command reads a log looking for failures.
 */
export function huntsForFailure(command: string): boolean {
  return FAILURE_HUNT_RE.test(command)
}

/**
 * Milliseconds since `logPath` was last written, or undefined when it cannot
 * be read. An unreadable path is evidence of nothing, so the caller stays
 * silent on it.
 */
export function ageOf(
  logPath: string,
  config: { readonly now?: number | undefined },
): number | undefined {
  const cfg = { __proto__: null, ...config } as typeof config
  try {
    return (cfg.now ?? Date.now()) - statSync(logPath).mtimeMs
  } catch {
    return undefined
  }
}

/**
 * The stale log this command reads for failures, or undefined.
 */
export function staleLogRead(
  command: string,
  config: {
    readonly now?: number | undefined
    readonly staleAfterMs?: number | undefined
  },
): string | undefined {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!huntsForFailure(command)) {
    return undefined
  }
  const bar = cfg.staleAfterMs ?? STALE_AFTER_MS
  const paths = logPathsIn(command)
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const age = ageOf(paths[i]!, { now: cfg.now })
    if (age !== undefined && age > bar) {
      return paths[i]!
    }
  }
  return undefined
}

export const check = bashGuard(command => {
  const logPath = staleLogRead(command, {})
  if (logPath === undefined) {
    return undefined
  }
  return notify(
    `stale-log-read-nudge: ${logPath} is over two minutes old - re-run the one file before editing what it blames.`,
  )
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'nudge',
})

void runHook(hook, import.meta.url)
