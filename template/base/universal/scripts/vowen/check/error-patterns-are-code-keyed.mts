// Keel check — a pattern that branches on someone else's failure keys on the
// error CODE, and never mixes a code with prose in one pattern.
//
// The keel rule (CLAUDE.md "Branch on an error CODE, then an error TYPE"): a
// code is an API the tool maintains, its message is prose the next release
// rewords. A pattern matching wording rots silently, and the rot is invisible
// because a missing match reads as "no error found".
//
// This grades the ONE clause a machine can judge without guessing intent:
// never mix a code and a prose alternate in a single pattern. A reader meeting
// `/ERR_PNPM_FAILED_TO_PUBLISH|Unable to authenticate/` cannot tell which half
// is load-bearing, and the prose half makes the whole branch look
// wording-dependent. The fix is two entries at their two tiers — the codes
// first, the prose alternates after, marked as the fallback tier.
//
// Deliberately NOT graded here: a pattern made only of prose. A CLI's stdout
// carries no code and no error type, so wording is sometimes the only signal
// left, and the rule sanctions that as a marked last resort. Telling a
// sanctioned prose-only tier from an unsanctioned one needs the caller's
// intent, so that stays a human read.
//
// Scope: the repo's own source trees (src / scripts / .claude/hooks), skipping
// build output, vendored trees, node_modules, tests + fixtures. Tests are
// skipped because a spec legitimately asserts on both halves at once.
//
// Usage: node scripts/vowen/check/error-patterns-are-code-keyed.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

const SCAN_DIRS = ['src', 'scripts', '.claude/hooks']

const SKIP_DIR_NAMES = new Set([
  '_dist',
  '.git',
  'build',
  'coverage',
  'dist',
  'fixtures',
  'node_modules',
  'upstream',
])

const SOURCE_EXT = new Set(['.cjs', '.cts', '.mjs', '.mts', '.ts'])

/**
 * An error code as the tools actually spell them: a screaming-snake `ERR_*` /
 * `E*` identifier (`ERR_PNPM_FAILED_TO_PUBLISH`, `ENOENT`), or a numbered npm
 * code (`E401`). Two chars minimum after the `E` so a bare `EOF` inside prose
 * does not read as a code. Exported for tests.
 */
export const ERROR_CODE_RE = /\b(?:ERR_[A-Z][A-Z0-9_]+|E[A-Z]{2,}|E\d{3})\b/

/**
 * A prose alternate: three or more lowercase words in a row. Real wording
 * matches ("unable to authenticate", "no such file"); an identifier, a path,
 * and a single word do not. Exported for tests.
 */
export const PROSE_RE = /[a-z]+ [a-z]+ [a-z]+/

/**
 * Regex literals in `text`, as their source between the slashes. Skips a
 * division that only looks like one by rejecting a body that opens with a
 * space, and never spans a line end. Exported for tests.
 */
export function findRegexLiterals(text: string): string[] {
  const found: string[] = []
  const re = /\/((?:[^/\\\r\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+)\/[dgimsuvy]*/g
  let match = re.exec(text)
  while (match !== null) {
    const body = match[1]
    if (body !== undefined && !body.startsWith(' ')) {
      found.push(body)
    }
    match = re.exec(text)
  }
  return found
}

/**
 * Whether one pattern mixes a code with a prose alternate. Both halves must be
 * separated by an alternation, so a code sitting inside one sentence is not a
 * mix. Exported for tests.
 */
export function mixesCodeAndProse(patternBody: string): boolean {
  if (!patternBody.includes('|')) {
    return false
  }
  const alternates = patternBody.split('|')
  const hasCode = alternates.some(alt => ERROR_CODE_RE.test(alt))
  const hasProse = alternates.some(
    alt => !ERROR_CODE_RE.test(alt) && PROSE_RE.test(alt),
  )
  return hasCode && hasProse
}

export interface MixedPatternHit {
  readonly file: string
  readonly line: number
  readonly pattern: string
}

export function scanText(text: string, file: string): MixedPatternHit[] {
  const hits: MixedPatternHit[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    for (const body of findRegexLiterals(line)) {
      if (mixesCodeAndProse(body)) {
        hits.push({ file, line: i + 1, pattern: body })
      }
    }
  }
  return hits
}

function scanRepo(repoRoot: string): MixedPatternHit[] {
  const hits: MixedPatternHit[] = []
  const walk = (abs: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(abs)
    } catch {
      return
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      if (SKIP_DIR_NAMES.has(entry)) {
        continue
      }
      const child = path.join(abs, entry)
      let isDir = false
      try {
        isDir = statSync(child).isDirectory()
      } catch {
        continue
      }
      if (isDir) {
        walk(child)
        continue
      }
      if (!SOURCE_EXT.has(path.extname(entry))) {
        continue
      }
      // A spec asserts on both halves at once by design.
      if (/\.(?:fuzz|spec|test)\./.test(entry)) {
        continue
      }
      const rel = normalizePath(path.relative(repoRoot, child))
      let text: string
      try {
        text = readFileSync(child, 'utf8')
      } catch {
        continue
      }
      hits.push(...scanText(text, rel))
    }
  }
  for (let i = 0, { length } = SCAN_DIRS; i < length; i += 1) {
    walk(path.join(repoRoot, SCAN_DIRS[i]!))
  }
  return hits
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const hits = scanRepo(REPO_ROOT)
  if (hits.length) {
    logger.fail(
      '[check-error-patterns-are-code-keyed] a pattern mixes an error code with prose:',
    )
    logger.group()
    for (const hit of hits) {
      logger.fail(`${hit.file}:${hit.line} — /${hit.pattern}/`)
    }
    logger.error(
      'What: one pattern carries both a code alternate and a wording alternate.',
    )
    logger.error(
      'Saw: a branch where the next release can reword the prose half while the code half still matches, so a reader cannot tell which half is load-bearing.',
    )
    logger.error(
      'Fix: split it. Put the codes in a code-keyed entry, and the wording in a separate entry a comment marks as the last-resort tier.',
    )
    logger.groupEnd()
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-error-patterns-are-code-keyed] no pattern mixes a code with prose.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks that error patterns key on codes, never mixed with prose',
  help: `Usage: node scripts/vowen/check/error-patterns-are-code-keyed.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
