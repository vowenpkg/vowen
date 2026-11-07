#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedKeelPrettierignorePath } from '../paths/util.mts'
// Keel-wide check: the two STATIC ignore surfaces cover every GENERATED_GLOBS
// entry, `**/`-anchored.
//
// GENERATED_GLOBS (scripts/vowen/constants/generated-globs.mts) is the single
// source of truth for generated/vendored trees. The importing consumers (oxlint
// ignorePatterns, vitest exclude, the test.mts staged-filter) spread it and can
// never drift. The format + git surfaces are static text formats that cannot
// import a module:
//
//   - format — .config/vowen/.prettierignore must carry each entry verbatim
//     (`**/<dir>/**`) or as its dir form (`**/<dir>/`).
//   - git    — the keel-canonical .gitignore block (spliced by the cascade
//     from the keel's commit-cascade gitignore-keel-block source)
//     must carry each entry's dir form.
//
// A bare, unanchored twin (`dist/`) does NOT count: the .prettierignore matcher
// roots at the ignore file's directory (see
// prettierignore-globs-are-anchored.mts), and the keel convention is one
// canonical `**/`-anchored spelling per surface so the lists stay greppable
// against the module.
//
// Vacuous pass when .config/vowen/.prettierignore is absent (a non-keel
// repo). When .gitignore has no keel-canonical block, a pre-cascade repo,
// the whole file is scanned instead so coverage is still asserted.
//
// Exit: 0 = both surfaces cover every entry; 1 = at least one uncovered entry.
// Usage: node scripts/vowen/check/generated-globs-are-consistent.mts [--quiet]

import {
  KEEL_CANONICAL_END_SENTINEL,
  spliceKeelCanonicalContent,
} from '../fs/vowen-canonical-splice.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  isKeelMarkerBeginLine,
  isKeelMarkerEndLine,
} from '../../../.claude/hooks/vowen/_shared/vowen-markers.mts'
import {
  GENERATED_GLOBS,
  GENERATED_SOURCE_GLOBS,
} from '../constants/generated-globs.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const GITIGNORE_PATH = '.gitignore'
const PRETTIERIGNORE_PATH = sharedKeelPrettierignorePath('.config')

export interface UncoveredGlob {
  readonly forms: readonly string[]
  readonly glob: string
}

/**
 * The accepted `**`/``-anchored spellings of one GENERATED_GLOBS entry:
 * the entry itself (`**`/`dist/**`, the contents form) and its dir form
 * (`**`/`dist/`, what the .gitignore block uses). Both ignore the whole
 * tree under gitignore-style matching.
 */
export function coveringForms(glob: string): string[] {
  if (glob.endsWith('/**')) {
    return [glob, glob.slice(0, -2)]
  }
  return [glob]
}

/**
 * The active, non-blank, non-comment, patterns of an ignore surface, trimmed.
 */
export function activePatterns(content: string): Set<string> {
  const patterns = new Set<string>()
  const lines = content.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (trimmed !== '' && !trimmed.startsWith('#')) {
      patterns.add(trimmed)
    }
  }
  return patterns
}

/**
 * Every GENERATED_GLOBS entry the surface does not cover with one of its
 * `**`/``-anchored forms. Pure over the surface content so tests exercise it
 * with inline fixtures.
 */
export function findUncoveredGlobs(
  content: string,
  globs: readonly string[],
): UncoveredGlob[] {
  const present = activePatterns(content)
  const uncovered: UncoveredGlob[] = []
  for (let i = 0, { length } = globs; i < length; i += 1) {
    const glob = globs[i]!
    const forms = coveringForms(glob)
    if (!forms.some(f => present.has(f))) {
      uncovered.push({ forms, glob })
    }
  }
  return uncovered
}

/**
 * The region of a .gitignore this check asserts against: the keel-canonical
 * block, exclusive of its markers, when present — that is the cascade-owned
 * source the entries must live in — else the whole file, so a pre-cascade
 * repo is still checked rather than false-greening.
 */
export function gitignoreScanRegion(content: string): string {
  const lines = content.split(/\r?\n/)
  const beginIdx = lines.findIndex(l => isKeelMarkerBeginLine(l))
  const endIdx = lines.findIndex(l => isKeelMarkerEndLine(l))
  if (beginIdx !== -1 && endIdx > beginIdx) {
    return lines.slice(beginIdx + 1, endIdx).join('\n')
  }
  return content
}

function reportUncovered(
  surface: string,
  uncovered: UncoveredGlob[],
  fix: string,
): void {
  for (let i = 0, { length } = uncovered; i < length; i += 1) {
    const u = uncovered[i]!
    logger.error(
      `  ${surface}: no covering pattern for ${u.glob}\n` +
        `    Saw: none of ${u.forms.join(' / ')} present; every GENERATED_GLOBS entry needs a **/-anchored twin on this static surface.\n` +
        `    Fix: ${fix}`,
    )
  }
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const prettierignoreAbs = path.join(REPO_ROOT, PRETTIERIGNORE_PATH)
  if (!existsSync(prettierignoreAbs)) {
    // No keel .prettierignore, a non-keel repo — nothing to assert.
    return
  }
  const gitignoreAbs = path.join(REPO_ROOT, GITIGNORE_PATH)
  const gitignoreContent = existsSync(gitignoreAbs)
    ? readFileSync(gitignoreAbs, 'utf8')
    : ''
  const uncoveredFormat = findUncoveredGlobs(
    spliceKeelCanonicalContent(
      readFileSync(prettierignoreAbs, 'utf8'),
      KEEL_CANONICAL_END_SENTINEL,
    ),
    [...GENERATED_GLOBS, ...GENERATED_SOURCE_GLOBS],
  )
  const uncoveredGit = findUncoveredGlobs(
    gitignoreScanRegion(gitignoreContent),
    [...GENERATED_GLOBS, ...GENERATED_SOURCE_GLOBS],
  )
  const total = uncoveredFormat.length + uncoveredGit.length
  if (total === 0) {
    if (!quiet) {
      logger.log(
        `${PRETTIERIGNORE_PATH} + ${GITIGNORE_PATH} cover every GENERATED_GLOBS entry.`,
      )
    }
    return
  }
  logger.error(
    `generated-globs-are-consistent: ${total} GENERATED_GLOBS ${total === 1 ? 'entry' : 'entries'} missing from a static ignore surface.`,
  )
  reportUncovered(
    PRETTIERIGNORE_PATH,
    uncoveredFormat,
    'add the entry to the canonical .config/vowen/.prettierignore (template/base/universal/.config/vowen/.prettierignore in the keel) and cascade.',
  )
  reportUncovered(
    GITIGNORE_PATH,
    uncoveredGit,
    "add the dir form to KEEL_ENTRIES in the keel's scripts/repo/commit-cascade/checks/gitignore-keel-block.mts and re-cascade (`pnpm run sync`).",
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies the static ignore surfaces cover every GENERATED_GLOBS entry',
  help: `Usage: node scripts/vowen/check/generated-globs-are-consistent.mts [flags]

  --quiet  suppress the success message`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
