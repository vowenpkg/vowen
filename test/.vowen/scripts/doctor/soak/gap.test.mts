import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatSoakFinding,
  parseSoakViolations,
} from '../../../../../.vowen/scripts/doctor/soak/gap.mts'

test('parseSoakViolations returns empty array when no soak errors appear', () => {
  assert.deepEqual(parseSoakViolations(''), [])
  assert.deepEqual(parseSoakViolations('Packages: +12\nDone in 1.5s\n'), [])
})

test('parseSoakViolations handles ERR_PNPM_NO_MATURE_MATCHING_VERSION block and reset', () => {
  const output = [
    'ERR_PNPM_NO_MATURE_MATCHING_VERSION No matching version found for pkg-a@1.2.3',
    'No matching version found for pkg-a@1.2.3, please wait',
    'pkg-b@2.0.0 is not published yet',
    '',
    '  some unrelated line after blank separator',
  ].join('\n')

  assert.deepEqual(parseSoakViolations(output), ['pkg-a@1.2.3', 'pkg-b@2.0.0'])
})

test('parseSoakViolations parses inline, anywhere, and minimumReleaseAge patterns deduplicated and sorted', () => {
  const output = [
    'WARN @scope/z-pkg@3.1.0 is not mature enough',
    'ERR No matching version found for alpha@0.1.0',
    '  beta@1.0.0 was published at 2026-01-01T00:00:00Z, within the minimumReleaseAge cutoff (7d)',
    '  alpha@0.1.0 was published at 2026-01-01T00:00:00Z, within the minimumReleaseAge cutoff (7d)',
  ].join('\r\n')

  assert.deepEqual(parseSoakViolations(output), [
    '@scope/z-pkg@3.1.0',
    'alpha@0.1.0',
    'beta@1.0.0',
  ])
})

test('formatSoakFinding extracts package name for scoped, unscoped, and unversioned specs', () => {
  const scoped = formatSoakFinding('@acme/widget@1.2.3')
  assert.equal(scoped.fixable, false)
  assert.equal(scoped.where, 'pnpm-workspace.yaml minimumReleaseAgeExclude')
  assert.match(scoped.what, /'@acme\/widget@1\.2\.3'/)
  assert.match(scoped.saw, /'@acme\/widget@1\.2\.3'/)
  assert.match(scoped.wanted, /'@acme\/widget@1\.2\.3'/)
  assert.match(scoped.fix, /pnpm view @acme\/widget time --json/)
  assert.match(scoped.fix, /- '@acme\/widget@1\.2\.3'/)

  const unscoped = formatSoakFinding('lodash@4.17.21')
  assert.match(unscoped.fix, /pnpm view lodash time --json/)

  const bareScope = formatSoakFinding('@acme')
  assert.match(bareScope.fix, /pnpm view @acme time --json/)

  const plain = formatSoakFinding('unversioned-pkg')
  assert.match(plain.fix, /pnpm view unversioned-pkg time --json/)
})
