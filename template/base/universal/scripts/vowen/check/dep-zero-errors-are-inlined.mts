// Keel check — a dep-0 file inlines errorMessage, it never disables the rule.
//
// The keel rule (CLAUDE.md "dep-zero-inlining"): a file that runs before
// `pnpm install` cannot import `@fleet/lib`, but it must not answer the
// `keel/prefer-vowen-lib-error-message` rule with a disable comment. It
// inlines the faithful `if`-form copy of the helper instead, so the rule is
// satisfied by real equivalence rather than suppressed. A disable rots: the day
// the rule tightens, the suppressed site drifts and nobody sees it.
//
// This grades the one shape a machine can judge: an `oxlint-disable` directive
// naming `keel/prefer-vowen-lib-error-message` in a `.mjs` source. Finding
// one fails the check and points at the inline pattern.
//
// Scope: the repo's own `.mjs` source trees (scripts / .github/actions),
// skipping build output, vendored trees, node_modules, and fixtures. `.mjs` is
// the dep-0 extension; a `.mts` compiles through the toolchain and imports the
// lib directly, so it never needs the inline copy.
//
// Usage: node scripts/vowen/check/dep-zero-errors-are-inlined.mts [--quiet]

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

const SCAN_DIRS = ['scripts', '.github/actions', 'template/base/universal']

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

/**
 * The rule a dep-0 file must satisfy by inlining, never by disabling.
 */
export const GUARDED_RULE = 'keel/prefer-vowen-lib-error-message'

/**
 * Whether a line is an oxlint-disable directive naming the guarded rule.
 * Matches the `-line`, `-next-line`, and block forms, and the guarded rule
 * anywhere in the directive's rule list. Exported for tests.
 */
export function disablesGuardedRule(line: string): boolean {
  if (!line.includes('oxlint-disable')) {
    return false
  }
  return line.includes(GUARDED_RULE)
}

export interface DisableHit {
  readonly file: string
  readonly line: number
}

export function scanText(text: string, file: string): DisableHit[] {
  const hits: DisableHit[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    if (disablesGuardedRule(lines[i]!)) {
      hits.push({ file, line: i + 1 })
    }
  }
  return hits
}

function scanRepo(repoRoot: string): DisableHit[] {
  const hits: DisableHit[] = []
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
      if (path.extname(entry) !== '.mjs') {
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
      '[check-dep-zero-errors-are-inlined] a dep-0 file disables the rule instead of inlining:',
    )
    logger.group()
    for (const hit of hits) {
      logger.fail(`${hit.file}:${hit.line}`)
    }
    logger.error(
      `What: an oxlint-disable naming ${GUARDED_RULE} in a dep-0 .mjs.`,
    )
    logger.error(
      'Saw: the rule suppressed by a comment, which drifts silently the day the rule tightens.',
    )
    logger.error(
      'Fix: inline the faithful if-form errorMessage copy and route the call through it, then drop the disable. See docs/vowen/agents.md/dep-zero-inlining.md.',
    )
    logger.groupEnd()
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-dep-zero-errors-are-inlined] no dep-0 file disables the rule.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that a dep-0 .mjs inlines errorMessage rather than disabling the rule',
  help: `Usage: node scripts/vowen/check/dep-zero-errors-are-inlined.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
