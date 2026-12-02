/**
 * @file Pure decision logic for .vowen/scripts/test.mts's post-run summary: a
 *   vitest exit code of 0 means "no failures", which is also true when every
 *   matched test was skipped, or when nothing matched at all. Both are silent
 *   greens that prove nothing — the defect this module exists to close (a
 *   real incident: `pnpm test <file>` reported "All tests passed" over a
 *   suite that was 100% skipped locally, nearly waving through a runtime
 *   change to a published package). Takes the counts read back from
 *   run-vitest.mts and decides which of three outcomes applies, plus the
 *   notice text for the two non-pass ones. No I/O, no vitest import — the
 *   fast in-process decision this file's own tests exercise directly.
 */

export interface TestSummaryCounts {
  readonly failed: number
  readonly passed: number
  readonly total: number
}

export type TestOutcome = 'allSkipped' | 'noTestsMatched' | 'pass'

// `total === 0` and `passed === 0` are also true for `noTestsMatched` (a
// vacuous 0/0/0), so the empty-scope check runs first: it is the more
// specific, more actionable diagnosis (bad path/filter vs. a suite that
// skip-gated itself).
export function decideTestOutcome(counts: TestSummaryCounts): TestOutcome {
  if (counts.total === 0) {
    return 'noTestsMatched'
  }
  if (counts.passed === 0) {
    return 'allSkipped'
  }
  return 'pass'
}

// Mirrors lint.mts's `zeroScopeNotice` voice: short, states the verdict, and
// names the fix. `rerunHint` is the literal argv the operator ran (e.g.
// `test/npm/is-async-function.test.mts`), so the fix line is copy-pasteable.
export function allSkippedNotice(
  counts: TestSummaryCounts,
  rerunHint: string,
): string {
  return (
    `${counts.total} test(s) matched, 0 executed — this is NOT a pass. Every matched test was skipped.\n` +
    `Check the suite for a skip gate (e.g. FORCE_TEST=1) before trusting this run — rerun: ${rerunHint}`
  )
}

// A distinct diagnosis from `allSkippedNotice`: nothing matched at all is a
// bad path or filter, not a suite that skipped itself.
export function noTestsMatchedNotice(label: string): string {
  return (
    `0 test files matched — this is NOT a pass. Scope ${label} resolved to no test files.\n` +
    'For the whole-tree verdict: pnpm test --all'
  )
}

/**
 * A named path that LOOKS like a test file but is not on disk.
 *
 * Always a typo: there is no reason to name a spec that does not exist. It was
 * silently dropped from the named-files set, so it fell through to the
 * warn-and-pass branch — measured, `pnpm test <three paths>` ran two of them,
 * reported "All tests passed", and exited 0 while one path matched nothing.
 * A scope that silently covers less than asked is the failure this whole
 * runner's zero-match plumbing exists to prevent.
 */
export function missingTestFilesNotice(files: readonly string[]): string {
  return (
    `${files.length} named test file(s) do not exist — this is NOT a pass:\n` +
    files.map(file => `  ${file}`).join('\n') +
    '\nCheck the path; a spec that moved between unit/ and integration/ keeps its name.'
  )
}

// The hard-stop case: every named path IS a test file present on disk, and the
// run still collected nothing. A filter typo cannot explain that, so the config
// excludes those paths and the specs are DARK — they run in no scope at all,
// and a warning here reads as "nothing to do". The files are named so the
// operator sees which ones, and the config path with them, since its `exclude`
// is the only setting that skips a path the include glob otherwise reaches.
export function uncollectedTestFilesNotice(
  files: readonly string[],
  configPath: string,
): string {
  return (
    `Tests failed: ${files.length} named test file(s) exist on disk and NONE were collected.\n` +
    `Where: ${files.join(', ')}\n` +
    `Saw: 0 collected; wanted: every named file run. The vitest \`exclude\` in ${configPath} skips them, so they are dark in every scope, not just this one.\n` +
    'Fix: move the spec to a collected home (a hook spec belongs at test/repo/{unit,integration}/hooks/<name>.test.mts), or run it under the runner that owns its current home.'
  )
}
