import assert from 'node:assert/strict'
import test from 'node:test'

import { findCoverageExclusions } from '../../../../.vowen/scripts/test-support/coverage-exclusions.mts'

test('findCoverageExclusions detects vitest exclusion patterns without valid reasons', () => {
  const source = [
    "import { it as spec, describe, test as t, helper } from 'vitest'",
    "import * as vt from 'vitest'",
    "import { it as otherIt } from 'other-pkg'",
    '',
    'const runCond = hasCoverage ? it.skip : it',
    'const runAlt = isCoverage ? noop : t',
    'const nonCoverage = isCI ? it.skip : it',
    'const nonTest = isCoverage ? foo : bar',
    '',
    "spec.fails('failing spec', () => {})",
    "vt.describe.skipIf(inCoverage)('skipped suite', () => {})",
    "t.runIf(!coverageEnabled)('conditional test', () => {})",
    "describe.skipIf(isCI)('ci only', () => {})",
    "otherIt.fails('from other package', () => {});",
    '(() => {})();',
    '',
    "it('with fails option', { fails: true }, () => {})",
    "it('with string key fails option', { 'fails': true }, () => {})",
    "it('with fails false', { fails: false }, () => {})",
    "it('with spread and coverage skip', { ...baseOpts, skip: coverage }, () => {})",
    "it('with plain skip boolean', { skip: true }, () => {})",
    "it.each([1])('chained call', () => {})",
  ].join('\n')

  const findings = findCoverageExclusions(source)
  assert.deepEqual(findings, [
    { line: 5, kind: 'coverage-dependent test alias' },
    { line: 6, kind: 'coverage-dependent test alias' },
    { line: 10, kind: 'expected failure' },
    { line: 11, kind: 'coverage-dependent test' },
    { line: 12, kind: 'coverage-dependent test' },
    { line: 17, kind: 'expected failure' },
    { line: 18, kind: 'expected failure' },
    { line: 20, kind: 'coverage-dependent test' },
  ])
})

test('findCoverageExclusions respects nearby test-exclusion reason comments and rejects short or distant ones', () => {
  const source = [
    '// test-exclusion: valid reason that exceeds twenty chars',
    "it.fails('covered by nearby reason', () => {})",
    '',
    '// test-exclusion: too short',
    "it.fails('reason too short', () => {})",
    '',
    '// test-exclusion: valid reason that is way too far away',
    '',
    '',
    '',
    '',
    "it.fails('distant comment does not count', () => {})",
  ].join('\n')

  const findings = findCoverageExclusions(source)
  assert.deepEqual(findings, [
    { line: 5, kind: 'expected failure' },
    { line: 12, kind: 'expected failure' },
  ])
})

test('findCoverageExclusions falls back to tsx parsing and throws on invalid syntax', () => {
  const tsxSource = [
    'const view = <div data-ok={true} />',
    "it.fails('tsx exclusion', () => {})",
  ].join('\n')

  assert.deepEqual(findCoverageExclusions(tsxSource), [
    { line: 2, kind: 'expected failure' },
  ])

  assert.throws(
    () => findCoverageExclusions('const broken = ('),
    /Cannot audit test exclusions: invalid test source/,
  )
})
