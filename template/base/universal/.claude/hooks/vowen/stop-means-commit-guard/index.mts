#!/usr/bin/env node
import { findGitRoot } from '@fleet/lib-stable/git/repo'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commitInFlight, isStopRequest } from '../_shared/stop-request.mts'
import {
  bypassPhrasePresent,
  readHumanUserText,
} from '../_shared/transcript.mts'

/**
 * The phrase that leaves the tree exactly as it is.
 */
export const BYPASS_PHRASE = 'Allow stop-means-commit bypass'

/**
 * Edit distance between two short strings, insertion/deletion/substitution/
 * adjacent-transposition each costing 1 (the "optimal string alignment"
 * variant of Damerau-Levenshtein — transposition matters here because
 * "sotp"/"stpo" are exactly the typos a fast, urgent "STOP" produces).
 *
 * Pure and exported: a typo-tolerance rule lives or dies on its edge cases.
 */
export function editDistance(a: string, b: string): number {
  const la = a.length
  const lb = b.length
  const d: number[][] = []
  for (let i = 0; i <= la; i += 1) {
    d.push(Array.from({ length: lb + 1 }, () => 0))
    d[i]![0] = i
  }
  for (let j = 0; j <= lb; j += 1) {
    d[0]![j] = j
  }
  for (let i = 1; i <= la; i += 1) {
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i]![j] = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + cost,
      )
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1)
      }
    }
  }
  return d[la]![lb]!
}

/**
 * True for "stop" itself and any single-typo miss of it — "sto", "stpo",
 * "sotp", "stoop", "stap" — case-insensitively. Distance <= 1 from a 4-letter
 * word only ever reaches 3-5 letters, so the length check is a cheap
 * short-circuit before the DP table runs.
 */
export function isStopTypo(word: string): boolean {
  const w = word.toLowerCase()
  return Math.abs(w.length - 4) <= 1 && editDistance(w, 'stop') <= 1
}

/**
 * A bare, emphatic "stop" (or a one-typo miss of it) and nothing else —
 * "STOP!", "stop stop!!!", "Stop.", "stpo", "sotp sotp" — matched only when
 * EVERY word on the first line is one, so "stop and commit what you have" or
 * "stop once tests pass" never match this: those carry other words too.
 * Same authority as {@link BYPASS_PHRASE} for this guard: leave the tree
 * exactly as it is. Someone typing this fast is not going to spell out the
 * full bypass phrase first, let alone spell "stop" correctly while doing it.
 */
export function isEmphaticStopOverride(text: string | undefined): boolean {
  if (!text) {
    return false
  }
  const firstLine = text.replace(/\r\n/g, '\n').split(/\r?\n/)[0] ?? ''
  const words = firstLine
    .trim()
    .replace(/[!.]+$/, '')
    .split(/[\s,]+/)
    .filter(Boolean)
  return words.length > 0 && words.every(isStopTypo)
}

/**
 * The repo-relative path a `git status --porcelain` line names.
 *
 * Porcelain v1 writes two status columns, then a space, then the path, and
 * spells a rename `old -> new` where the NEW path is the one on disk.
 *
 * Reads the path as everything past the FIRST whitespace run rather than
 * slicing a fixed width, because lib spawn returns trimmed stdout: a ` M path`
 * line arrives as `M path`, and a width-3 slice then eats the filename's first
 * character. That bug is invisible — the guard simply stops matching.
 *
 * Pure and exported, because this parse is where it silently goes wrong.
 */
export function pathFromPorcelainLine(line: string): string {
  const match = /^\s*\S{1,2}\s+(?<rest>.*)$/.exec(line)
  const rest = match?.groups?.['rest']?.trim()
  if (!rest) {
    return ''
  }
  const rel = normalizePath(rest)
  const arrow = rel.indexOf(' -> ')
  return arrow === -1 ? rel : rel.slice(arrow + ' -> '.length)
}

export function checkoutDirtyPaths(porcelain: string): string[] {
  return porcelain.split(/\r?\n/).map(pathFromPorcelainLine).filter(Boolean)
}

function listCheckoutDirtyPaths(gitRoot: string): string[] {
  const status = spawnSync('git', ['status', '--porcelain'], {
    cwd: gitRoot,
    stdioString: true,
  })
  return status.status === 0
    ? checkoutDirtyPaths(String(status.stdout ?? ''))
    : []
}

function renderUncommittedNotice(dirty: readonly string[]): string {
  const shown = dirty.slice(0, 8).map(p => `  - ${p}`)
  const more =
    dirty.length > shown.length
      ? [`  …and ${dirty.length - shown.length} more.`]
      : []
  return [
    `stop-means-commit-guard: a pause was asked for, and the current checkout has ${dirty.length} uncommitted path(s).`,
    `fix: finish the commit (stop means land, not freeze); the user types ${BYPASS_PHRASE} to leave the tree as-is.`,
    `${shown.concat(more).join('; ')}`,
  ].join('\n')
}

export const check = (payload: ToolCallPayload): GuardResult => {
  const transcriptPath = payload?.transcript_path
  // HUMAN turns only: a "pause" relayed by another agent or an injected summary
  // is not the operator asking.
  const latestHumanText = readHumanUserText(transcriptPath, 1)
  if (!isStopRequest(latestHumanText)) {
    return undefined
  }
  if (
    bypassPhrasePresent(transcriptPath, BYPASS_PHRASE) ||
    isEmphaticStopOverride(latestHumanText)
  ) {
    return undefined
  }
  const cwd = payload?.cwd || process.env['CLAUDE_PROJECT_DIR'] || ''
  if (!cwd) {
    return undefined
  }
  const gitRoot = findGitRoot(cwd)
  if (!gitRoot) {
    return undefined
  }
  // A commit is already running — a pre-commit gate working through its lint
  // and tests, most often. STOP means stop FORWARD action, and finishing the
  // commit is not forward action; interrupting it only leaves a stale
  // index.lock for the next turn to clear.
  if (commitInFlight(gitRoot)) {
    return undefined
  }
  const dirty = listCheckoutDirtyPaths(gitRoot)
  if (!dirty.length) {
    return undefined
  }
  return block(renderUncommittedNotice(dirty))
}

export const hook = defineHook({
  bypass: ['stop-means-commit'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'Stop',
  type: 'guard',
})
void runHook(hook, import.meta.url)
