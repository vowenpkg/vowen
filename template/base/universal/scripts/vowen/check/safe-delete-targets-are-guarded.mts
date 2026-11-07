#!/usr/bin/env node
/*
 * @file Assertion: a delete target BUILT from a variable goes through the root
 *   refusal in `_shared/safe-delete-guard.mts`, never a raw `safeDelete`.
 *
 *   `path.join(base, segment)` returns `base` whenever `segment` is `''` or
 *   `'.'`. Every such call site is therefore one failed parse away from
 *   deleting its base directory, and when that base is a repo root the `.git`
 *   directory goes with it. `existsSync` does not help: it returns TRUE for a
 *   repo root. That is a checkout destroyed, not a stale file removed.
 *
 *   The dependency's own cwd guard is not a substitute. It is armed only when
 *   `force` is off, and @fleet/lib 6.7.0 derived `force` from
 *   `opts.force !== false` — TRUE for a call that passes no options at all —
 *   so the guard was unreachable on exactly the default calls these sites
 *   make. A repo pinned below 7.0.0 has no protection underneath it.
 *
 *   So the law is structural and local: `safeDelete(path.join(…))` and
 *   `safeDeleteSync(path.join(…))` are banned outright; the guarded wrappers
 *   `strictDelete` / `strictDeleteSync` take their place and refuse
 *   an empty, dot, root, cwd-ancestor, or repo-root target before any I/O.
 *   A literal-only target (`safeDelete(SOME_CONST)`) is untouched — the rule
 *   targets composition, which is where the collapse happens.
 *
 *   Scope: `scripts/` and `.claude/hooks/` in this repo, plus the `template/`
 *   payload that every keel member receives. The guard module itself is
 *   exempt — it is the thing being wrapped.
 *
 *   Exit codes: 0 — every composed delete target is guarded; 1 — a raw
 *   composed delete, reported with file:line and the exact replacement.
 *
 *   Usage: node scripts/vowen/check/safe-delete-targets-are-guarded.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT } from '../paths.mts'
import { gitSync } from '../git/exec.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The banned shape: a raw safeDelete / safeDeleteSync whose target is COMPOSED
// with path.join. `strictDelete…` does not match — the `guarded` prefix
// makes the identifier a different word.
/**
 * Whether a line is comment text rather than code.
 *
 * Deliberately line-shaped rather than a parse: this rule reads raw source so
 * it can run on any file the keel ships, including ones a TS parser would
 * refuse. `//`, `/*` and a `*` continuation cover every comment form the keel
 * writes; a banned call hidden after code on a `/* … *\/` line is not a
 * pattern anyone writes, and a false NEGATIVE there is cheaper than the false
 * positive that made this gate unreadable.
 */
export function isCommentLine(text: string): boolean {
  const trimmed = text.trimStart()
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  )
}

const RAW_COMPOSED_DELETE_RE =
  /(?<![A-Za-z])safeDelete(?:Sync)?\s*\(\s*path\.join/

// The guard module is the wrapper itself, so it calls the raw primitive by
// design. Relative to the repo root, with forward slashes.
const EXEMPT_SUFFIXES: readonly string[] = [
  'scripts/vowen/fs/strict.mts',
  'template/base/universal/scripts/vowen/fs/strict.mts',
]

export interface RawDeleteViolation {
  file: string
  line: number
  text: string
}

/**
 * Whether a repo-relative path is scanned: keel/repo scripts and hooks, in
 * this tree and in the template payload. Pure.
 */
export function isScannedPath(relPath: string): boolean {
  const unix = normalizePath(relPath)
  if (EXEMPT_SUFFIXES.some(suffix => unix.endsWith(suffix))) {
    return false
  }
  if (!unix.endsWith('.mts') && !unix.endsWith('.mjs')) {
    return false
  }
  return (
    unix.startsWith('scripts/') ||
    unix.startsWith('.claude/hooks/') ||
    unix.startsWith('template/')
  )
}

/**
 * Find raw composed delete targets in one file's text. Pure — exported so the
 * specs drive the matcher without a tree.
 */
export function findRawComposedDeletes(config: {
  file: string
  text: string
}): RawDeleteViolation[] {
  const cfg = { __proto__: null, ...config } as typeof config
  const found: RawDeleteViolation[] = []
  const lines = cfg.text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const text = lines[i]!
    // A COMMENT naming the banned form is documentation, not a call. Without
    // this the rule matches its own docblock — which is the one place the
    // banned shape MUST appear in prose, to say what is banned — and the check
    // is then permanently red. A gate that always fails teaches the reader to
    // skip it, so it stops catching the thing it exists for.
    if (isCommentLine(text)) {
      continue
    }
    if (RAW_COMPOSED_DELETE_RE.test(text)) {
      found.push({ file: cfg.file, line: i + 1, text: text.trim() })
    }
  }
  return found
}

/**
 * The operator-facing report for one violation. Pure.
 */
export function formatRawDeleteViolation(v: RawDeleteViolation): string {
  return (
    `  What:  a delete target composed with path.join bypasses the root refusal.\n` +
    `  Where: ${v.file}:${v.line}\n` +
    `  Saw:   ${v.text}\n` +
    `         Wanted: strictDelete / strictDeleteSync from _shared/safe-delete-guard.mts.\n` +
    `  Fix:   an empty or "." segment collapses the join onto its base directory;\n` +
    `         swap the call for the guarded wrapper so the target is refused before any I/O.`
  )
}

/**
 * Every tracked path in the repo, forward-slashed. An untracked file ships to
 * nobody, so the scan follows git.
 */
export function collectTrackedFiles(repoRoot: string): string[] {
  const result = gitSync(['ls-files', '-z'], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    return []
  }
  const { stdout } = result
  const listed = typeof stdout === 'string' ? stdout : String(stdout)
  return listed.split('\0').filter(Boolean).map(normalizePath)
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const files = collectTrackedFiles(REPO_ROOT)
  const violations: RawDeleteViolation[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    if (!isScannedPath(rel)) {
      continue
    }
    let text = ''
    try {
      text = readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    } catch {
      continue
    }
    violations.push(...findRawComposedDeletes({ file: rel, text }))
  }
  if (violations.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        'safe-delete-targets-are-guarded: every composed delete target goes through the root refusal.',
      )
    }
    return
  }
  logger.error(
    `[safe-delete-targets-are-guarded] ${violations.length} raw composed delete target(s):`,
  )
  for (let i = 0, { length } = violations; i < length; i += 1) {
    logger.error(formatRawDeleteViolation(violations[i]!))
  }
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that delete targets composed with path.join go through the root refusal',
  help: `Usage: node scripts/vowen/check/safe-delete-targets-are-guarded.mts [flags]
  --quiet   suppress the success line`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
