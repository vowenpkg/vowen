import assert from 'node:assert/strict'
import test from 'node:test'

import {
  allSkippedNotice,
  decideTestOutcome,
  missingTestFilesNotice,
  noTestsMatchedNotice,
  uncollectedTestFilesNotice,
} from '../../../../.vowen/scripts/test-runner/summary-decision.mts'

test('decideTestOutcome distinguishes noTestsMatched, allSkipped, and pass', () => {
  assert.equal(
    decideTestOutcome({ failed: 0, passed: 0, total: 0 }),
    'noTestsMatched',
  )
  assert.equal(
    decideTestOutcome({ failed: 0, passed: 0, total: 4 }),
    'allSkipped',
  )
  assert.equal(decideTestOutcome({ failed: 0, passed: 2, total: 4 }), 'pass')
  assert.equal(decideTestOutcome({ failed: 1, passed: 1, total: 2 }), 'pass')
})

test('allSkippedNotice reports matched count and copy-pasteable rerun hint', () => {
  const notice = allSkippedNotice(
    { failed: 0, passed: 0, total: 7 },
    'test/npm/is-async-function.test.mts',
  )
  assert.equal(
    notice,
    '7 test(s) matched, 0 executed — this is NOT a pass. Every matched test was skipped.\n' +
      'Check the suite for a skip gate (e.g. FORCE_TEST=1) before trusting this run — rerun: test/npm/is-async-function.test.mts',
  )
})

test('noTestsMatchedNotice includes scope label and full-suite hint', () => {
  assert.equal(
    noTestsMatchedNotice('changed'),
    '0 test files matched — this is NOT a pass. Scope changed resolved to no test files.\n' +
      'For the whole-tree verdict: pnpm test --all',
  )
})

test('missingTestFilesNotice lists every missing path with count', () => {
  const notice = missingTestFilesNotice([
    'test/unit/a.test.mts',
    'test/integration/b.test.mts',
  ])
  assert.equal(
    notice,
    '2 named test file(s) do not exist — this is NOT a pass:\n' +
      '  test/unit/a.test.mts\n' +
      '  test/integration/b.test.mts\n' +
      'Check the path; a spec that moved between unit/ and integration/ keeps its name.',
  )
})

test('uncollectedTestFilesNotice names dark files and vitest config path', () => {
  const notice = uncollectedTestFilesNotice(
    ['test/custom/a.test.mts', 'test/custom/b.test.mts'],
    '.config/repo/vitest.config.mts',
  )
  assert.equal(
    notice,
    'Tests failed: 2 named test file(s) exist on disk and NONE were collected.\n' +
      'Where: test/custom/a.test.mts, test/custom/b.test.mts\n' +
      'Saw: 0 collected; wanted: every named file run. The vitest `exclude` in .config/repo/vitest.config.mts skips them, so they are dark in every scope, not just this one.\n' +
      'Fix: move the spec to a collected home (a hook spec belongs at test/repo/{unit,integration}/hooks/<name>.test.mts), or run it under the runner that owns its current home.',
  )
})
