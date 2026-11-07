#!/usr/bin/env node
/*
 * @file Claude Code PreToolUse hook — upstream-read-nudge.
 *
 * Makes a read of a pinned `upstream/` reference tree DELIBERATE. A vendored
 * upstream is a large body of someone else's code; pulling it into context is
 * paid for on every later turn of the session. Porting from one is a sanctioned
 * workflow, so this never blocks - it asks for the reason once, and stays quiet
 * for the rest of a session that has already named one.
 *
 * Fires on:
 *   - a Read whose `file_path` sits under `upstream/`.
 *   - a Bash command that STREAMS content out of `upstream/`: the `cat` family,
 *     a line-printing `rg`/`grep`, or either one run from a working dir inside
 *     the tree.
 *
 * Stays silent when a recent user turn names a porting task (port, lock-step,
 * vendor, submodule, conformance, re-pin, or the word `upstream` itself), when
 * the target is outside `upstream/`, and outside a keel repo.
 *
 * Companion hooks, non-overlapping by design: `no-upstream-edit-guard` and
 * `upstream-is-read-only-guard` block WRITES, `no-copyleft-source-read` blocks
 * content reads of the copyleft roster. This nudge is the only surface that
 * speaks to a permissively-licensed read, and it only nudges.
 *
 * Convention: docs/vowen/agents.md/upstream-references.md.
 */

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isKeelTarget } from '../_shared/vowen-context.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { commandWorkingDir, parseCommands } from '../_shared/shell-command.mts'
import { readUserText } from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

export const triggers: readonly string[] = ['upstream/']

/**
 * How many recent user turns the porting-intent scan reads. Wide enough that
 * the read of file twelve in a port is still covered by the turn that opened
 * the port, narrow enough that a port finished long ago stops vouching for an
 * unrelated read later on.
 */
export const PORTING_LOOKBACK_USER_TURNS = 12

// Binaries that stream a file's BYTES to stdout. `ls` / `tree` / a name-only
// `find` are deliberately absent: they emit names, which cost nothing.
const CONTENT_READERS = new Set([
  'bat',
  'cat',
  'head',
  'less',
  'more',
  'nl',
  'od',
  'strings',
  'tail',
  'xxd',
])

// Search binaries that print MATCHING LINES by default.
const SEARCH_BINARIES = new Set(['grep', 'rg', 'ripgrep'])

// Flags that reduce a search to paths or per-path tallies, which is a listing
// rather than content.
const SEARCH_PATH_ONLY_FLAGS = new Set([
  '--count',
  '--files',
  '--files-with-matches',
  '--files-without-match',
  '-c',
  '-l',
])

/**
 * Phrases that mark a porting task as in flight. Deliberately generous: the
 * cost of a missed nudge is one quiet turn, while the cost of nagging a reader
 * who already said what they are doing is the hook getting ignored.
 */
export const PORTING_INTENT_PATTERNS: readonly RegExp[] = [
  /\bport(?:ed|ing|s)?\b/i,
  /\block[\s-]?step(?:ped|ping)?\b/i,
  /\bvendor(?:ed|ing)?\b/i,
  /\bupstream\b/i,
  /\bsubmodule/i,
  /\bconformance\b/i,
  /\bre-?pin(?:ned|ning)?\b/i,
]

/**
 * True when a path resolves into an `upstream/` reference tree. The segment is
 * matched anywhere so an absolute path and a nested workspace package's own
 * `upstream/` both count.
 */
export function isUnderUpstream(arg: string): boolean {
  const p = normalizePath(arg)
  return (
    p === 'upstream' || p.startsWith('upstream/') || p.includes('/upstream/')
  )
}

/**
 * True when a search invocation prints only paths or tallies. Covers the long
 * flags, the bare `-l`/`-c`, and a short-flag cluster such as `-rl`.
 */
export function isPathOnlySearch(args: readonly string[]): boolean {
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (SEARCH_PATH_ONLY_FLAGS.has(arg)) {
      return true
    }
    if (/^-[A-Za-z]+$/.test(arg) && arg.includes('l')) {
      return true
    }
  }
  return false
}

/**
 * The first `upstream/` path a Bash command would stream content out of, or
 * undefined. The command's working dir counts too, so `cd upstream/<name> &&
 * rg pattern` is seen even though no operand carries the segment.
 */
export function detectUpstreamRead(command: string): string | undefined {
  const cwd = commandWorkingDir(command)
  const cwdIsUpstream = isUnderUpstream(cwd)
  const commands = parseCommands(command)
  for (let i = 0, { length } = commands; i < length; i += 1) {
    const cmd = commands[i]!
    const bare = cmd.args.filter(a => !a.startsWith('-'))
    if (CONTENT_READERS.has(cmd.binary)) {
      for (let j = 0, { length: blen } = bare; j < blen; j += 1) {
        if (isUnderUpstream(bare[j]!)) {
          return bare[j]!
        }
      }
      if (cwdIsUpstream && bare.length > 0) {
        return cwd
      }
    } else if (SEARCH_BINARIES.has(cmd.binary)) {
      if (isPathOnlySearch(cmd.args)) {
        continue
      }
      // The first bare operand is the PATTERN unless `-e`/`--regexp` supplied
      // it, so skipping it keeps a search FOR the text of an upstream path from
      // reading as a search INSIDE that path.
      const patternIsFlagged =
        cmd.args.includes('-e') || cmd.args.includes('--regexp')
      for (
        let j = patternIsFlagged ? 0 : 1, { length: blen } = bare;
        j < blen;
        j += 1
      ) {
        if (isUnderUpstream(bare[j]!)) {
          return bare[j]!
        }
      }
      if (cwdIsUpstream) {
        return cwd
      }
    }
  }
  return undefined
}

/**
 * True when a recent user turn names a porting task, which makes an upstream
 * read the deliberate act this nudge exists to ask for.
 */
export function portingTaskInFlight(
  transcriptPath: string | undefined,
): boolean {
  const text = readUserText(transcriptPath, PORTING_LOOKBACK_USER_TURNS)
  if (!text) {
    return false
  }
  for (let i = 0, { length } = PORTING_INTENT_PATTERNS; i < length; i += 1) {
    if (PORTING_INTENT_PATTERNS[i]!.test(text)) {
      return true
    }
  }
  return false
}

/**
 * The one-line nudge naming the target and the two cheaper routes.
 */
export function formatUpstreamReadNudge(target: string): string {
  return verdictLine(
    'hint',
    'upstream-read-nudge',
    `reading "${target}" pulls pinned upstream bytes into context for the rest of the session - name the port you are doing, or enumerate first with ls / rg -l (docs/vowen/agents.md/upstream-references.md)`,
  )
}

/**
 * The upstream path this tool call would read, or undefined when it reads none.
 */
export function upstreamReadTarget(
  payload: ToolCallPayload,
): string | undefined {
  const tool = payload?.tool_name
  const input = payload?.tool_input
  if (tool === 'Read') {
    const filePath = typeof input?.file_path === 'string' ? input.file_path : ''
    return filePath && isUnderUpstream(filePath) ? filePath : undefined
  }
  if (tool === 'Bash') {
    const command = typeof input?.command === 'string' ? input.command : ''
    return command ? detectUpstreamRead(command) : undefined
  }
  return undefined
}

export function check(payload: ToolCallPayload): GuardResult {
  const target = upstreamReadTarget(payload)
  if (
    !target ||
    portingTaskInFlight(payload?.transcript_path) ||
    !isKeelTarget(payload)
  ) {
    return undefined
  }
  return notify(formatUpstreamReadNudge(target))
}

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'Read'],
  triggers,
  type: 'nudge',
})

void runHook(hook, import.meta.url)
