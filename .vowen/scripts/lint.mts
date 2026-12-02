import { workflowNameFiles } from './lint/workflow-names.mts'
/* eslint-disable no-shadow -- nested cached-length for-loops */
// Nested cached-length for-loops intentionally reuse `i`/`length` names for the
// vowen-wide cached-loop idiom; renaming would diverge from the codebase
// pattern.
/**
 * @file Canonical minimal lint runner for socket-* repos. Scope modes: Explicit
 *   positional file paths (e.g. `pnpm run lint <file…>`) lint exactly those
 *   files, tracked or brand-new — they win over every flag below, including
 *   --all. Otherwise: (default, or explicit --modified / its alias --changed)
 *   Lint files modified in the working tree vs HEAD. --staged Lint files in the
 *   git index (used by .git-hooks/pre-commit). --range=A..B Lint the files the
 *   commits in A..B carry, repeatable (used by .git-hooks/vowen/pre-push, whose
 *   working tree can hold a parallel session's untracked WIP that the push does
 *   not carry). --all Lint the entire workspace.
 *   Flags: --fix Auto-fix issues. --quiet Suppress progress output. If the
 *   chosen scope has no lintable files, the run checks nothing and says so ("0
 *   files checked — this is NOT a pass") instead of reporting "Lint passed";
 *   the whole-tree verdict comes only from --all. Config or
 *   infrastructure changes (.config/oxlintrc.json,
 *   .config/oxfmtrc.json, tsconfig*.json, pnpm-lock.yaml, .config/**,
 *   scripts/**, package.json) escalate to `--all` automatically, since they can
 *   affect everything — EXCEPT under `--staged`, the pre-commit path, which
 *   always scopes strictly to the staged files so the commit hook stays fast (a
 *   config/scripts edit staged for commit would otherwise re-lint the whole
 *   tree, blowing the ≤10s pre-commit budget). The whole-tree correctness net
 *   for such changes is the pre-push gate + CI, not the commit hook: a config
 *   or scripts path inside the pushed range escalates that gate to `--all`.
 *   This is the minimal zero-dependency reference implementation; the oxlint /
 *   oxfmt / markdownlint / plugin-load runners live in
 *   `_shared/lint-runners.mts`. Larger repos (vowen-lib, vowen-registry,
 *   vowen-sdk-js, etc.) use a richer version based on.
 *   shared helpers; this one keeps the same CLI contract so pre-commit hooks
 *   and CI work identically across repos.
 */

import { getScriptArgs } from './process/script-output.mts'
import { isAgent } from './env/agents.mts'
import { normalizePath } from './paths/normalize.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { getScriptLogger } from './process/script-output.mts'

import {
  acquireFixerLock,
  describeHolder,
  fixerLockPath,
} from './process/fixer-lock.mts'
import { isSyncedMirrorPath } from './fs/sync-mirror-scope.mts'
import {
  TECH_DEBT_VIOLATION_LIMIT,
  techDebtDisposition,
} from './constants/tech-debt.mts'
import { collectSoftFileSizeFindings } from './lint/file-size-debt.mts'
import {
  filterFormatIgnored,
  getAllFiles,
  getModifiedFiles,
  getRangeFiles,
  getStagedFiles,
  isNeverGated,
} from './lint/format-scope.mts'
import { createLintRunners } from './lint/run.mts'
import { REPO_ROOT } from './paths.mts'
import {
  resolveExplicitFiles,
  resolveRangeSpecs,
  resolveScopeMode,
} from './lint/scope-flags.mts'
import type { ScopeMode } from './lint/scope-flags.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { isWin32 } from './constants/platform.mts'

import type { ScriptMeta } from './process/main/run.mts'

// Re-exported for existing consumers (test/repo/unit/lint.test.mts) — the
// canonical definition lives in _shared/scope-flags.mts so fix.mts can reuse
// it without importing this CLI module and its top-level argv/runner side
// effects.
export { resolveExplicitFiles }

const logger = getScriptLogger()

const args = getScriptArgs()
const mode = resolveScopeMode(args)
const fix = args.includes('--fix')
const quiet =
  args.includes('--quiet') || (isAgent() && !args.includes('--verbose'))
// On Windows, `pnpm` is a .cmd shim that Node refuses to exec directly via
// spawnSync (CVE-2024-27980 hardening). The shell wrapper resolves the shim; on
// POSIX we keep direct invocation so no shell-quoting surface is introduced.
const useShell = isWin32()

const LINTABLE_EXTS = new Set(['.cjs', '.cts', '.js', '.mjs', '.mts', '.ts'])

const MARKDOWN_EXTS = new Set(['.md', '.mdx'])
const FORMATTABLE_EXTS = new Set([
  ...LINTABLE_EXTS,
  ...MARKDOWN_EXTS,
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
])

// Paths that, when touched, force a full-workspace lint.
const ESCALATION_PATTERNS = [
  /^\.config\//,
  /^scripts\//,
  /^pnpm-lock\.yaml$/,
  /^tsconfig.*\.json$/,
  /^package\.json$/,
  /^lockstep\.schema\.json$/,
]

function log(msg: string): void {
  if (!quiet) {
    logger.log(msg)
  }
}

const { runAll, runFiles } = createLintRunners({
  fix,
  log,
  quiet,
  stdio: quiet ? 'pipe' : 'inherit',
  useShell,
})

function reportFileSizeDebt(files: readonly string[]): number {
  const findings = collectSoftFileSizeFindings(files)
  const disposition = techDebtDisposition(findings.length)
  if (disposition === 'clear') {
    return 0
  }
  const message =
    disposition === 'warning'
      ? `File-size tech debt: ${findings.length} finding(s), below the ${TECH_DEBT_VIOLATION_LIMIT}-finding block limit. Split these files:`
      : `File-size tech-debt limit reached: ${findings.length} finding(s); limit ${TECH_DEBT_VIOLATION_LIMIT}. Split files over 500 lines before continuing.`
  if (disposition === 'warning') {
    logger.warn(message)
  } else {
    logger.error(message)
  }
  for (const finding of findings) {
    logger.substep(`${finding.file} (${finding.lines} lines)`)
  }
  return disposition === 'block' ? 1 : 0
}

function runAllWithFileSizeDebt(): number {
  const lintStatus = runAll()
  const eligibleFiles = getAllFiles().filter(
    file =>
      existsSync(file) &&
      !isSyncedMirrorPath(file) &&
      !isNeverGated(normalizePath(file)),
  )
  const formatFiles = filterFormatIgnored(
    eligibleFiles.filter(file =>
      FORMATTABLE_EXTS.has(path.extname(file).toLowerCase()),
    ),
  )
  const debtStatus = reportFileSizeDebt(filterLintable(formatFiles))
  return lintStatus || debtStatus
}

export function shouldEscalate(files: string[]): boolean {
  for (let i = 0, { length } = files; i < length; i += 1) {
    const f = files[i]!
    for (let i = 0, { length } = ESCALATION_PATTERNS; i < length; i += 1) {
      const pattern = ESCALATION_PATTERNS[i]!
      if (pattern.test(f)) {
        return true
      }
    }
  }
  return false
}

// Whether a run in `mode` over `files` escalates to a full-workspace lint.
// `staged` NEVER escalates — the pre-commit hook must stay within its ≤10s
// budget, so it scopes strictly to the staged files regardless of which
// infrastructure paths they touch. `modified`/`all` keep the escalation net.
export function escalatesForScope(mode: ScopeMode, files: string[]): boolean {
  if (mode === 'staged') {
    return false
  }
  return shouldEscalate(files)
}

// Union the paths carried by every `--range=` spec, deduped and order-stable.
// A push updating several refs yields several ranges, and the gate owes one
// verdict over all of them rather than one run per ref.
function collectRangeFiles(specs: readonly string[]): string[] {
  const seen = new Set<string>()
  for (let i = 0, { length } = specs; i < length; i += 1) {
    const files = getRangeFiles(specs[i]!)
    for (let j = 0, { length: fileCount } = files; j < fileCount; j += 1) {
      seen.add(files[j]!)
    }
  }
  return [...seen]
}

function filterLintable(files: string[]): string[] {
  return files.filter(f => LINTABLE_EXTS.has(path.extname(f)) && existsSync(f))
}

/**
 * The zero-scope verdict, in its two forms.
 *
 * A run whose scope held files but linted none of them checked nothing, so it
 * is not a pass — a bare "No modified files; skipping lint." line reads exactly
 * like a green gate, and a clean-tree run hid 15 lint errors and a type error
 * behind that reading.
 *
 * A commit that carries only generated, mirrored, or non-code files is the
 * different case: there was nothing to check, so nothing went unchecked. Saying
 * "NOT a pass" there trains the reader to ignore the phrase, which costs the
 * real warning its force. That form omits the marker `.git-hooks` greps for, so
 * it does not raise `GATE INCOMPLETE`.
 *
 * @param scopeMode - The scope that resolved empty.
 * @param options - Scope detail.
 *
 * @returns The line to print instead of "Lint passed".
 */
export function zeroScopeNotice(
  scopeMode: string,
  options?: { candidateCount?: number | undefined } | undefined,
): string {
  const { candidateCount = 0 } = { __proto__: null, ...options } as {
    candidateCount?: number | undefined
  }
  if (candidateCount > 0) {
    return (
      `0 of ${candidateCount} file(s) lintable — nothing to check. ` +
      `Scope ${scopeMode.toUpperCase()} held only generated, mirrored, or ` +
      'non-code files.'
    )
  }
  return (
    `0 files checked — this is NOT a pass. ` +
    `Scope ${scopeMode.toUpperCase()} resolved to no lintable files.\n` +
    'For the whole-tree verdict: pnpm run lint --all'
  )
}

/**
 * Emit the zero-scope verdict. Routed through `logger.warn`, not `log`, so
 * `--quiet` cannot swallow it: the flag suppresses progress, and this is the
 * verdict. The exit code stays 0 — `.git-hooks/vowen/pre-commit`
 * (`lint --staged`), the pre-push chain, and the worktree land re-assert
 * (explicit file args) all run this over sets that legitimately hold nothing
 * lintable, and a non-zero exit would red-light every docs-only commit. `--all`
 * never reaches a zero scope, so it needs no exit-code change to stay honest.
 */
function warnZeroScope(scopeMode: string, candidateCount = 0): void {
  const notice = zeroScopeNotice(scopeMode, { candidateCount })
  if (candidateCount > 0) {
    // Informational: the scope held files and none of them were ever this
    // gate's to check, so no verdict is missing. Routed through `log` so it
    // reads as the no-op it is.
    log(notice)
    return
  }
  logger.warn(notice)
}

/**
 * The loud-scope contract for fix runs: a `--fix` outside `--all` only touches
 * the files git already sees as changed, so a repo-wide autofix campaign run
 * that way is a SILENT no-op on the whole backlog (two delegated wave runs
 * reported success while fixing nothing, 2026-07-07). Every scoped fix run
 * ends with this reminder so the operator can tell "fixed my edits" apart
 * from "fixed the repo".
 */
export function fixScopeReminder(scopeMode: string): string {
  return (
    `fix applied to ${scopeMode.toUpperCase()} files only — the repo-wide backlog is untouched.\n` +
    'For a wave: pnpm run lint --fix --all.'
  )
}

// Lint `files`, already scoped, and report pass/fail + the fix-scope
// reminder. `scopeLabel` names the scope in the progress log — the git-diff
// mode ('modified'/'staged') or 'explicit' for argv-named files.
function lintFileSet(scopeLabel: string, files: string[]): void {
  const nameFiles = workflowNameFiles({
    files: files.filter(file => existsSync(file)),
  })
  const eligibleFiles = files.filter(
    file =>
      existsSync(file) &&
      !isSyncedMirrorPath(file) &&
      !isNeverGated(normalizePath(file)),
  )
  const formatFiles = filterFormatIgnored(
    eligibleFiles.filter(file =>
      FORMATTABLE_EXTS.has(path.extname(file).toLowerCase()),
    ),
  )
  const extLintable = filterLintable(files)
  const lintable = filterLintable(formatFiles)
  const markdownFiles = eligibleFiles.filter(file =>
    MARKDOWN_EXTS.has(path.extname(file).toLowerCase()),
  )
  const ignoredCount = extLintable.length - lintable.length
  if (ignoredCount > 0) {
    log(
      `${ignoredCount} format-ignored mirror file(s) skipped (sync payload — gated at the template source).`,
    )
  }
  const scopeCount = new Set([...formatFiles, ...markdownFiles, ...nameFiles])
    .size
  log(
    `Lint scope: ${scopeLabel} (${scopeCount} of ${files.length} files lintable)`,
  )
  // Nothing lintable survived the filters: say so as the verdict rather than
  // letting runFiles() return 0 and print "Lint passed" over an empty set.
  if (scopeCount === 0) {
    // `files.length` separates the two forms: files present and none lintable
    // is a no-op, an empty scope is a missing verdict.
    warnZeroScope(scopeLabel, files.length)
    if (fix) {
      log(fixScopeReminder(scopeLabel))
    }
    return
  }
  const lintStatus = runFiles(lintable, {
    formatFiles,
    markdownFiles,
    nameFiles,
  })
  const debtStatus = reportFileSizeDebt(lintable)
  process.exitCode = lintStatus || debtStatus
  if (process.exitCode === 0) {
    log('Lint passed')
  } else {
    logger.fail('Lint failed')
  }
  if (fix) {
    log(fixScopeReminder(scopeLabel))
  }
}

function main(): void {
  // Mutating (--fix) runs hold the repo-scoped fixer lock so concurrent or
  // zombie fixers never race the same tree; read-only lint runs stay
  // lock-free. fix.mts already holds the lock when it spawns this runner —
  // acquireFixerLock's env-var reentrancy makes the nested acquire a no-op.
  if (!fix) {
    runLint()
    return
  }
  const lock = acquireFixerLock(
    fixerLockPath(REPO_ROOT),
    '.vowen/scripts/lint.mts --fix',
  )
  if (!lock.acquired) {
    logger.fail(`lint: ${describeHolder(lock.holder)}`)
    process.exitCode = 1
    return
  }
  try {
    runLint()
  } finally {
    lock.release()
  }
}

function runLint(): void {
  // Explicit positional file paths win over every scope mode (including
  // --all): they name exactly what to lint, tracked or brand-new, so the
  // git-diff/whole-tree scoping below never gets a say over them.
  const explicitFiles = resolveExplicitFiles(args)
  if (explicitFiles.length > 0) {
    lintFileSet('explicit', explicitFiles)
    return
  }

  if (mode === 'all') {
    log('Lint scope: all')
    process.exitCode = runAllWithFileSizeDebt()
    if (process.exitCode === 0) {
      log('Lint passed')
    } else {
      logger.fail('Lint failed')
    }
    return
  }

  // Pushed-range scope, ahead of the working-tree scopes below and behind
  // `--all` so an explicit whole-tree request still wins. This is what
  // .git-hooks/vowen/pre-push passes: the tree that hook runs in is a shared
  // checkout that can hold a parallel session's untracked WIP, so scoping to
  // the working tree blocked pushes on files the push did not carry. The
  // escalation net still applies — a range that touches config or scripts can
  // change the verdict for files it does not name.
  const rangeSpecs = resolveRangeSpecs(args)
  if (rangeSpecs.length > 0) {
    const rangeFiles = collectRangeFiles(rangeSpecs)
    if (rangeFiles.length === 0) {
      warnZeroScope('range')
      if (fix) {
        log(fixScopeReminder('range'))
      }
      return
    }
    if (shouldEscalate(rangeFiles)) {
      log(`Config files changed; escalating to full lint.`)
      process.exitCode = runAllWithFileSizeDebt()
      if (process.exitCode === 0) {
        log('Lint passed')
      } else {
        logger.fail('Lint failed')
      }
      return
    }
    lintFileSet('range', rangeFiles)
    return
  }

  const files = mode === 'staged' ? getStagedFiles() : getModifiedFiles()

  if (files.length === 0) {
    warnZeroScope(mode)
    if (fix) {
      log(fixScopeReminder(mode))
    }
    return
  }

  if (escalatesForScope(mode, files)) {
    log(`Config files changed; escalating to full lint.`)
    process.exitCode = runAllWithFileSizeDebt()
    if (process.exitCode === 0) {
      log('Lint passed')
    } else {
      logger.fail('Lint failed')
    }
    return
  }

  lintFileSet(mode, files)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'lints the chosen scope with oxlint + oxfmt (modified files by default)',
  help: `Usage: pnpm run lint [flags] [files...]

  [files...]           lint exactly these files (wins over every scope flag)
  --modified, --changed  lint files modified vs HEAD (the default)
  --staged             lint files in the git index (pre-commit path)
  --range=A..B         lint files the commits in A..B carry (pre-push path;
                       repeatable)
  --all                lint the entire workspace
  --fix                auto-fix issues
  --quiet              suppress progress output
  --verbose           restore routine output in agent sessions

  Agent sessions suppress routine progress and preserve diagnostics.`,
  json: 'result',
  intents: [
    'lint modified files with oxlint',
    'lint staged files',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
