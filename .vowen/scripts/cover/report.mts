import process from 'node:process'
import { formatCumulativeCoverage } from './cumulative-report.mts'
import type { LaneCoverageTotals } from './line-totals.mts'
/**
 * @file Coverage runner reporting helpers — threshold gating, output cleaning,
 *   unit-suite budget tracking, suite-failure explanation, and the terminal
 *   coverage display. Internal implementation detail for
 *   .vowen/scripts/cover/run.mts, which re-exports each helper under its public
 *   name (tests import them from cover/run.mts) — split out so cover/run.mts
 *   stays under the vowen's file-size cap.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { stripVTControlCharacters } from 'node:util'
import { debugNs } from './debug.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { normalizePath } from '../paths/normalize.mts'

import {
  configuredFastBudgetMs,
  TEST_BUDGET_MS,
} from '../constants/test-budget.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import type { CoverThresholds } from './discovery.mts'
import { COVERAGE_FINAL_PATH, REPO_ROOT } from '../paths.mts'
import { coveredCounts } from '../util/coverage-merge.mts'
import type {
  AggregateCoverage,
  CoverageFileFinal,
} from '../util/coverage-merge.mts'
import type { SuiteResult } from './run.mts'

const rootPath = REPO_ROOT

const logger = getScriptLogger()

export function isCoverageAgent(): boolean {
  return Boolean(
    process.env['CLAUDECODE'] ||
    process.env['CURSOR_AGENT'] ||
    process.env['CODEX_CI'],
  )
}

// Compare merged aggregate coverage against configured thresholds. Returns the
// list of metrics that fell short, empty when all pass or no thresholds set.
type MergedCoverage =
  // oxlint-disable-next-line vowen/prefer-refined-record -- JSON doc
  Record<string, CoverageFileFinal>

export function computeThresholdFailures(
  aggregate: AggregateCoverage | undefined,
  thresholds: CoverThresholds | undefined,
): string[] {
  if (!thresholds) {
    return []
  }
  // Fail CLOSED: thresholds are configured, so a missing aggregate (e.g. a
  // tier clobbered its coverage-final.json before the merge read it)
  // must fail the gate — returning "no failures" here shipped a false-green
  // run that reported success below its configured minimums.
  if (!aggregate) {
    return [
      'aggregate coverage unavailable (coverage-final.json missing or empty) — cannot verify thresholds',
    ]
  }
  const failures: string[] = []
  const metrics: ReadonlyArray<keyof CoverThresholds> = [
    'statements',
    'branches',
    'functions',
    'lines',
  ]
  for (let i = 0, { length } = metrics; i < length; i += 1) {
    const metric = metrics[i]!
    const min = thresholds[metric]
    if (min === undefined) {
      continue
    }
    const actual = Number.parseFloat(aggregate[metric])
    if (actual < min) {
      failures.push(`${metric} ${actual.toFixed(2)}% < ${min}%`)
    }
  }
  return failures
}

// Strip ANSI codes and decorative characters (✧, ︎ variation selector, ⚡) from
// text. Uses the local stripAnsi helper so there's one ANSI definition
// vowen-wide (the test helper at test/vowen/_shared/lib/output.mts wraps the
// same).
export function cleanOutputText(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/(?:⚡|✧|︎)\s*/g, '')
    .trim()
}

/**
 * The unit-suite wall-clock budget from the per-repo settings file
 * (`vitest.testBudgetMs`), falling back to the vowen budget. Fail-open: a
 * missing or torn settings file yields `TEST_BUDGET_MS`.
 *
 * Clamped to `TEST_BUDGET_MS`, which is the ceiling as well as the default.
 * The schema refuses a larger number; clamping here means a hand-edited or
 * unvalidated settings file cannot buy itself a longer unit tier either.
 */
export function resolveConfiguredTestBudgetMs(): number {
  return configuredFastBudgetMs(REPO_ROOT)
}

/**
 * Loud report-only budget warning (What / Where / Saw vs wanted / Fix). Stays
 * a warning until the vowen conforms, then ratchets to a hard failure.
 */
export function evaluateBudgetOverrun(
  suiteMs: number,
  budgetMs: number,
): boolean {
  if (suiteMs <= budgetMs) {
    return false
  }
  logger.warn(
    `[cover] unit suites exceeded the wall-clock budget: ${(suiteMs / 1000).toFixed(1)}s > ${(budgetMs / 1000).toFixed(0)}s.`,
  )
  logger.warn(
    `  The budget for this scope is ${(budgetMs / 1000).toFixed(0)}s. Move heavy external-suite /`,
  )
  logger.warn(
    '  cross-impl / built-artifact tests to the conformance tier: list their globs under',
  )
  logger.warn(
    '  `vitest.conformanceExclude` in .config/repo/vowen.json and pair them with a',
  )
  logger.warn(
    `  \`test:conformance\` runner script. \`vitest.testBudgetMs\` caps at ${TEST_BUDGET_MS}ms and tunes DOWN only.`,
  )
  logger.warn(
    '  If the run instead HUNG (no completion), investigate a hang — see the live',
  )
  logger.warn('  watchdog guidance above.')
  return true
}

export function parseTypeCoveragePercentValue(
  output: string,
): number | undefined {
  // Extracts a floating-point percentage from type-coverage output.
  // \( ... \)  — literal parens wrapping the fraction, e.g. "(123 / 456)"
  // [\d\s/]+   — digits, spaces, and "/" inside the parens
  // \s+        — whitespace separator between fraction and percentage
  // ([\d.]+)%  — capture group 1: the percentage digits before the "%" sign
  const match = output.match(/\([\d\s/]+\)\s+([\d.]+)%/)
  return match?.[1] ? Number.parseFloat(match[1]) : undefined
}

// The 12-line summary below filters the suite output down to error-ish
// lines, which hides the real diagnostic when a worker dies mid-run (a heap
// OOM abort, a SIGKILL, a vanished v8 report). Persist the COMPLETE output
// where the operator can read it; a masked failure is a silent strand.
function persistSuiteFailureOutput(
  name: string,
  result: SuiteResult,
): string | undefined {
  try {
    const dir = path.join(rootPath, '.cache', 'vowen', 'vowen-cover')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `last-failure-${name}.log`)
    writeThroughMirrorLock(
      file,
      `exit ${result.exitCode}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}\n`,
    )
    return file
  } catch {
    return undefined
  }
}

// Pull the FAILING test-file paths out of vitest's buffered output. cover runs
// vitest buffered (runQuietCommand), so a below-threshold / test-failure cut
// only re-emits the summary — the failing FILE names never reach the CI log
// only the runner's inaccessible last-failure log. Two vitest markers name a
// failing file: the "FAIL <path>" failure header and the file-tree entry
// "❯ <path> (N tests | M failed)". The count/threshold lines give totals, not
// paths — so without this the gate says "2 failed" but never WHICH two. Pure +
// exported for unit testing.
export function extractFailingTestFiles(lines: readonly string[]): string[] {
  const fileToken = String.raw`(\S+\.(?:test|spec)\.[cm]?[jt]sx?)`
  const failHeader = new RegExp(String.raw`(?:^|\s)FAIL\s+${fileToken}`)
  const failTreeEntry = new RegExp(
    String.raw`❯\s+${fileToken}\s+\([^)]*\bfailed\)`,
  )
  const paths = new Set<string>()
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const match = failHeader.exec(line) ?? failTreeEntry.exec(line)
    if (match?.[1]) {
      paths.add(match[1])
    }
  }
  return [...paths].toSorted()
}

function buildTimeoutFailureDetails(
  result: SuiteResult,
  maxLines: number,
): string[] {
  const deadline = cleanOutputText(result.stderr)
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.startsWith('[cover] Coverage deadline'))
  const progress = cleanOutputText(result.stdout)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(1 - maxLines)
  return [deadline ?? '[cover] Coverage deadline exceeded.', ...progress]
}

export function buildSuiteFailureReport(
  name: string,
  result: SuiteResult,
): string[] {
  if (result.exitCode === 0) {
    return []
  }
  const maxLines = 12
  const lines = cleanOutputText(result.stdout + result.stderr)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const errorLines = [
    ...new Set(
      lines.filter(line =>
        // `ERROR` keyword; vitest coverage threshold message ("does not meet"
        // / "threshold"); vitest final summary ("Tests N failed"); the vitest
        // per-file failure header ("FAIL <path>") and file-tree entry
        // ("❯ <path> (… | M failed)") that name WHICH files failed.
        /\bERROR\b|does not meet|threshold|Tests\s+\d+\s+failed|\bFAIL\b|\|\s*\d+\s+failed\)/i.test(
          line,
        ),
      ),
    ),
  ]
  const selected = result.timedOut
    ? buildTimeoutFailureDetails(result, maxLines)
    : errorLines.length > 0
      ? errorLines
      : lines.slice(-maxLines)
  const detail = selected.slice(0, maxLines).map(line => `  ${line}`)
  const failingFiles = extractFailingTestFiles(lines)
  const dumpPath = persistSuiteFailureOutput(name, result)
  return [
    `${name} suite failed (exit ${result.exitCode}):`,
    ...(failingFiles.length > 0
      ? [`  failing file(s): ${failingFiles.join(', ')}`]
      : []),
    ...detail,
    ...(dumpPath ? [`  full suite output: ${dumpPath}`] : []),
  ]
}

// The N files with the most UNCOVERED branches in the merged coverage-final
// (skips test files + files with no branches). Pure read; returns [] on any
// read/parse failure so the caller stays best-effort.
export function topUncoveredBranchFiles(
  limit: number,
  finalPath: string = COVERAGE_FINAL_PATH,
): Array<{ file: string; covered: number; total: number; missing: number }> {
  // The merged coverage file is a JSON document keyed by file path.
  // oxlint-disable-next-line vowen/prefer-refined-record -- JSON doc
  let merged: Record<string, CoverageFileFinal>
  try {
    merged = JSON.parse(readFileSync(finalPath, 'utf8')) as MergedCoverage
  } catch {
    return []
  }
  const rows: Array<{
    file: string
    covered: number
    total: number
    missing: number
  }> = []
  for (const [abs, entry] of Object.entries(merged)) {
    const rel = normalizePath(path.relative(rootPath, abs))
    if (rel.endsWith('.test.mts') || /(?:^|\/)test\//.test(rel)) {
      continue
    }
    let total = 0
    const branchArrs = Object.values(entry?.b ?? {})
    for (let i = 0, { length } = branchArrs; i < length; i += 1) {
      total += branchArrs[i]!.length
    }
    if (total === 0) {
      continue
    }
    const { branches: covered } = coveredCounts(entry)
    const missing = total - covered
    if (missing > 0) {
      rows.push({ covered, file: rel, missing, total })
    }
  }
  rows.sort((a, b) => b.missing - a.missing)
  return rows.slice(0, limit)
}

// Visibility: echo the aggregate + the top uncovered-branch files to stdout AND
// when running under Actions, GITHUB_STEP_SUMMARY, so a CI cover run surfaces
// its real number + the biggest gaps. Pure logging — best-effort, never throws.
export function emitCoverageVisibility(
  aggregate: AggregateCoverage | undefined,
  {
    typeCoveragePercent,
    cumulative,
    partial = false,
    showUncovered = !isCoverageAgent(),
  }: {
    typeCoveragePercent?: number | undefined
    cumulative?: LaneCoverageTotals | undefined
    partial?: boolean | undefined
    showUncovered?: boolean | undefined
  } = {},
): void {
  const top = aggregate ? topUncoveredBranchFiles(5) : []
  if (top.length > 0) {
    if (showUncovered) {
      logger.log('')
      logger.log(' Top uncovered-branch files:')
    }
    for (let i = 0, { length } = top; i < length; i += 1) {
      const r = top[i]!
      const message = `   ${r.covered}/${r.total} branches — ${r.file} (${r.missing} uncovered)`
      if (showUncovered) {
        logger.log(message)
      } else {
        debugNs('vowen:cover', message)
      }
    }
  }
  const summaryPath = process.env['GITHUB_STEP_SUMMARY']
  if (!summaryPath) {
    return
  }
  const lines = aggregate
    ? [
        '### Aggregate code coverage (Main + Isolated)',
        '',
        `- Statements: ${aggregate.statements}%`,
        `- Branches: ${aggregate.branches}%`,
        `- Functions: ${aggregate.functions}%`,
        `- Lines: ${aggregate.lines}%`,
      ]
    : ['### Code coverage', '']
  if (typeCoveragePercent !== undefined) {
    lines.push(`- Type coverage: ${typeCoveragePercent.toFixed(2)}%`)
  }
  lines.push(formatCumulativeCoverage(cumulative, { partial, prefix: '- ' }))
  if (top.length > 0) {
    lines.push('', '#### Top uncovered-branch files', '')
    for (let i = 0, { length } = top; i < length; i += 1) {
      const r = top[i]!
      lines.push(
        `- \`${r.file}\` — ${r.covered}/${r.total} branches (${r.missing} uncovered)`,
      )
    }
  }
  lines.push('')
  try {
    appendFileSync(summaryPath, `${lines.join('\n')}\n`)
  } catch {
    // Best-effort: a missing/unwritable step-summary file must not fail cover.
  }
}

// Print the test summary, optional v8 detail table, and the coverage summary.
export function renderCodeCoverageDisplay(
  mainOutput: string,
  combinedOutput: string,
  aggregateCoverage: AggregateCoverage | undefined,
  {
    showDetail,
    typeCoveragePercent,
    showUncovered,
    cumulative,
    partial = false,
  }: {
    showDetail: boolean
    cumulative?: LaneCoverageTotals | undefined
    partial?: boolean | undefined
    typeCoveragePercent: number | undefined
    showUncovered?: boolean | undefined
  },
): void {
  if (showDetail && !isCoverageAgent()) {
    const testSummaryMatch = combinedOutput.match(
      /Test Files\s+\d+[^\n]*\n[\s\S]*?Duration\s+[\d.]+m?s[^\n]*/,
    )
    if (testSummaryMatch) {
      logger.log('')
      logger.log(testSummaryMatch[0])
      logger.log('')
    }

    const coverageHeaderMatch = mainOutput.match(
      // Matches the v8 coverage table header block in full.
      // " % Coverage report from v8\n"  — literal heading line
      // ([-|]+)                          — capture group 1: separator row of dashes and pipes
      // \n([^\n]+)\n                     — capture group 2: the column-name row between separators
      // \1                               — backreference: the same separator row repeated below headers
      / % Coverage report from v8\n([-|]+)\n([^\n]+)\n\1/,
    )
    const allFilesMatch = mainOutput.match(
      /All files\s+\|\s+([\d.]+)\s+\|[^\n]*/,
    )
    if (coverageHeaderMatch && allFilesMatch) {
      logger.log(' % Coverage report from v8')
      logger.log(coverageHeaderMatch[1])
      logger.log(coverageHeaderMatch[2])
      logger.log(coverageHeaderMatch[1])
      logger.log(allFilesMatch[0])
      logger.log(coverageHeaderMatch[1])
      logger.log('')
    }
  }

  const codeCoveragePercent = aggregateCoverage
    ? Number.parseFloat(aggregateCoverage.statements)
    : (() => {
        const m = mainOutput.match(/All files\s+\|\s+([\d.]+)\s+\|/)
        return m?.[1] ? Number.parseFloat(m[1]) : 0
      })()

  emitCoverageVisibility(aggregateCoverage, {
    typeCoveragePercent,
    showUncovered,
    cumulative,
    partial,
  })

  if (isCoverageAgent()) {
    const metrics = aggregateCoverage
      ? `S ${aggregateCoverage.statements}% B ${aggregateCoverage.branches}% F ${aggregateCoverage.functions}% L ${aggregateCoverage.lines}%`
      : `code ${codeCoveragePercent.toFixed(2)}%`
    const types =
      typeCoveragePercent === undefined
        ? ''
        : `; types ${typeCoveragePercent.toFixed(2)}%`
    const combined = formatCumulativeCoverage(cumulative, {
      partial,
      prefix: '; ',
    })
    logger.log(`Coverage: ${metrics}${types}${combined}`)
    return
  }

  logger.log(' Coverage Summary')
  logger.log(' ───────────────────────────────')

  if (typeCoveragePercent !== undefined) {
    logger.log(` Type Coverage: ${typeCoveragePercent.toFixed(2)}%`)
  }
  logger.log(` Code Coverage: ${codeCoveragePercent.toFixed(2)}%`)

  if (aggregateCoverage) {
    logger.log('')
    logger.log(' Aggregate Code Coverage (Main + Isolated):')
    logger.log(
      `   Statements: ${aggregateCoverage.statements}% | Branches: ${aggregateCoverage.branches}%`,
    )
    logger.log(
      `   Functions:  ${aggregateCoverage.functions}% | Lines:    ${aggregateCoverage.lines}%`,
    )
  }

  logger.log(formatCumulativeCoverage(cumulative, { partial, prefix: ' ' }))

  logger.log('')
}

export function reportCoverageSuccess(): void {
  if (!isCoverageAgent()) {
    logger.success('Coverage completed successfully')
  }
}

export function reportCoverageLanguages(lines: readonly string[]): void {
  if (isCoverageAgent()) {
    debugNs('vowen:cover', ...lines)
    return
  }
  logger.log(' Coverage by language')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    logger.log(lines[index]!)
  }
}

export function reportCoverageHeader(): void {
  if (!isCoverageAgent()) {
    logger.log('Test Coverage')
  }
}
