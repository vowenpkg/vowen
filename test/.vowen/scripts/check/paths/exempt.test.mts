import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EXEMPT_FILE_PATTERNS,
  isExempt,
} from '../../../../../.vowen/scripts/check/paths/exempt.mts'

test('EXEMPT_FILE_PATTERNS is a non-empty list of RegExps', () => {
  assert.ok(Array.isArray(EXEMPT_FILE_PATTERNS))
  assert.ok(EXEMPT_FILE_PATTERNS.length > 0)
  for (const pattern of EXEMPT_FILE_PATTERNS) {
    assert.ok(pattern instanceof RegExp)
  }
})

test('isExempt matches canonical path constructors, scanners, hooks, and tests', () => {
  const exemptPaths = [
    'paths.mts',
    'packages/cli/scripts/paths.mts',
    'packages/cli/scripts/paths.cts',
    'packages/cli/scripts/paths.js',
    'packages\\cli\\scripts\\paths.mts',
    'packages/build-infra/lib/paths.mts',
    'packages/build-infra/lib/constants.mts',
    'scripts/vowen/check/paths.mts',
    'scripts/vowen/check/paths/rules.mts',
    'scripts\\vowen\\check\\paths\\scan-code.mts',
    'scripts/check-consistency.mts',
    '.claude/hooks/vowen/path-guard/index.mts',
    'test/repo/path-guard.test.mts',
    'test/repo/path-guard-hook.test.mts',
    'test/repo/path-guard-rules.test.mts',
    'path-guard.test.mts',
    'test/repo/check-paths-are-canonical.test.mts',
    'check-paths-are-canonical.test.mts',
  ]

  for (const filePath of exemptPaths) {
    assert.equal(isExempt(filePath), true, `Expected exempt: ${filePath}`)
  }
})

test('isExempt returns false for ordinary source and test files', () => {
  const nonExemptPaths = [
    'src/index.mts',
    'packages/cli/src/my-paths.mts',
    'packages/cli/src/paths.ts',
    'packages/build-infra/lib/other.mts',
    'test/repo/other.test.mts',
    'test/repo/path-guard-123.test.mts',
    '.vowen/scripts/check/other.mts',
  ]

  for (const filePath of nonExemptPaths) {
    assert.equal(isExempt(filePath), false, `Expected non-exempt: ${filePath}`)
  }
})
