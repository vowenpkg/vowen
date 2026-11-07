#!/usr/bin/env node
import { findGitRoot } from '@fleet/lib-stable/git/repo'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

/**
 * How many uncommitted checkout files reads as a sweep.
 *
 * Set where a batch stops being reviewable in one sitting. Below it, a wide
 * change is still one diff a reader can hold; above it, the reader is skimming
 * and a transform's mistake rides through unnoticed.
 */
export const SWEEP_THRESHOLD = 12

/**
 * Nudge once per multiple of the threshold rather than on every edit past it.
 *
 * A nudge on edit 13, 14, 15 … is noise the reader learns to skip, which is how
 * a cadence hook stops working. One at 12, the next at 24.
 */
export function shouldNudgeAt(count: number, threshold: number): boolean {
  return count > 0 && threshold > 0 && count % threshold === 0
}

/**
 * The repo-relative path a `git status --porcelain` line names.
 *
 * Two status columns, a space, then the path; a rename reads `old -> new` and
 * the NEW path is the one on disk. Reads past the FIRST whitespace run rather
 * than slicing a fixed width, because lib spawn returns trimmed stdout: a
 * ` M path` line arrives as `M path`, and a width-3 slice eats the filename's
 * first character.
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

export function countCheckoutDirty(porcelain: string): number {
  return porcelain.split(/\r?\n/).map(pathFromPorcelainLine).filter(Boolean)
    .length
}

export const check = (payload: ToolCallPayload): GuardResult => {
  const cwd = payload?.cwd || process.env['CLAUDE_PROJECT_DIR'] || ''
  if (!cwd) {
    return undefined
  }
  const gitRoot = findGitRoot(cwd)
  if (!gitRoot) {
    return undefined
  }
  // `-uall` because the default collapses a wholly-untracked directory to one
  // `?? dir/` line. A sweep that CREATES twelve files in a new directory would
  // otherwise count as one and never reach the threshold.
  const status = spawnSync('git', ['status', '--porcelain', '-uall'], {
    cwd: gitRoot,
    stdioString: true,
  })
  if (status.status !== 0) {
    return undefined
  }
  const count = countCheckoutDirty(String(status.stdout ?? ''))
  if (!shouldNudgeAt(count, SWEEP_THRESHOLD)) {
    return undefined
  }
  return notify(
    [
      `[uncommitted-sweep-nudge] ${count} checkout files are uncommitted.`,
      '',
      'Land what is already verifiable, then scope the rest. A chunk is landable',
      'when it has its own verification and leaves the gate green without the',
      'chunks after it.',
      '',
      "For a mechanical sweep: read the FIRST batch's diff before widening. A",
      'transform that over-matches does it on file 1 as readily as file 300, and',
      'a pass verified only at the end unwinds all at once.',
    ].join('\n'),
  )
}

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
