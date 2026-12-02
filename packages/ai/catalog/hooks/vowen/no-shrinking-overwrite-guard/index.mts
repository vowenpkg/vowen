#!/usr/bin/env node
// Claude Code PreToolUse(Write) hook — no-shrinking-overwrite-guard.
//
// Blocks a whole-file Write that replaces an existing file with substantially
// LESS content than it already holds.
//
// THE INCIDENT THIS CLOSES, MEASURED. An agent set out to create a lint rule it
// believed was missing, and wrote `prefer-safe-delete/index.mts`. The rule
// already existed, fully implemented in 250 lines and registered. The Write
// replaced it with 110 lines of a weaker design, and nothing objected: the
// content carried no secret, named no credential path, and touched no
// protected branch. Thirty tests went red immediately, and even that was
// misread as a spec to satisfy rather than evidence of destroyed work.
//
// A Write is CREATE-shaped in the agent's head and REPLACE-shaped on disk. That
// gap is the whole bug, and it is invisible unless something compares the two
// sizes.
//
// WHY SIZE AND NOT "WAS IT READ". Read-tracking needs session state this hook
// does not have, and an agent that read one line of a file would pass it. The
// byte count is the property that actually matters: replacing a large file with
// a small one discards work whether or not anyone looked first.
//
// SMALL FILES ARE EXEMPT. Rewriting a 12-line barrel or a stub is ordinary, and
// a percentage cut on a tiny file is noise. The floor keeps this quiet on the
// edits people make all day.
//
// Edit / MultiEdit are NOT matched. They are surgical by construction: they
// name the text they replace, so they cannot silently discard the rest.
//
// Bypass: `Allow shrinking-overwrite bypass` typed verbatim in a recent user
// turn — for a deliberate rewrite that legitimately collapses a file.

import { existsSync, readFileSync } from 'node:fs'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

/**
 * Lines below which a file is too small for a size comparison to mean anything.
 */
export const SMALL_FILE_LINES = 40

/**
 * The share of the original a replacement must keep to pass.
 *
 * 0.6 caught the incident (250 → 110 lines, 44% kept) with room to spare, while
 * leaving an ordinary tightening pass — dropping a third of a file — alone.
 */
export const MIN_RETAINED_RATIO = 0.6

export function countLines(text: string): number {
  return text.split(/\r?\n/).length
}

export interface ShrinkVerdict {
  readonly before: number
  readonly after: number
}

/**
 * The shrink this Write would cause, or undefined when it is acceptable.
 *
 * Pure + exported for the unit test: the caller supplies both texts, so no spec
 * needs a real file on disk.
 */
export function shrinkVerdict(
  existing: string,
  replacement: string,
): ShrinkVerdict | undefined {
  const before = countLines(existing)
  if (before < SMALL_FILE_LINES) {
    return undefined
  }
  const after = countLines(replacement)
  if (after >= before * MIN_RETAINED_RATIO) {
    return undefined
  }
  return { after, before }
}

export const check = editGuard((filePath, content, _payload) => {
  if (content === undefined || !filePath) {
    return undefined
  }
  // A path that does not exist yet is a genuine create, which is the whole
  // point of Write and must stay unimpeded.
  if (!existsSync(filePath)) {
    return undefined
  }
  let existing: string
  try {
    existing = readFileSync(filePath, 'utf8')
  } catch {
    // Unreadable, a directory, or binary: nothing to compare, so allow rather
    // than block on a file this guard cannot reason about.
    return undefined
  }
  const verdict = shrinkVerdict(existing, content)
  if (!verdict) {
    return undefined
  }
  const kept = Math.round((verdict.after / verdict.before) * 100)
  return block(
    `no-shrinking-overwrite-guard: this Write replaces ${verdict.before} lines with ${verdict.after} (${kept}% kept).\n` +
      'A Write REPLACES the whole file, so anything not in the new text is discarded.\n' +
      'fix: read the file first, or use Edit to change only the part you mean.',
  )
})

export const hook = defineHook({
  bypass: ['shrinking-overwrite'],
  check,
  event: 'PreToolUse',
  matcher: ['Write'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
