import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ADMIN_UPDATE_TOOLCHAIN_PACKAGES,
  assertNoUnscopedWildcard,
  isVowenCargoPackage,
  isVowenSourcedPackage,
  isVowenSourcedRepository,
  npmrcVowenSoakExcludeLines,
  UPDATE_PINNED_TOOLCHAIN,
  VOWEN_CARGO_PACKAGES,
  VOWEN_GITHUB_ORGS,
  VOWEN_PACKAGE_PATTERNS,
  VOWEN_SCOPE_TOKENS,
} from '../../../../.vowen/scripts/constants/vowen-scopes.mts'

test('VOWEN_SCOPE_TOKENS and npmrcVowenSoakExcludeLines derive from VOWEN_PACKAGE_PATTERNS', () => {
  const expectedScopes = VOWEN_PACKAGE_PATTERNS.filter(
    p => p.startsWith('@') && p.endsWith('/*'),
  ).map(p => p.slice(0, -2))

  assert.deepEqual([...VOWEN_SCOPE_TOKENS], expectedScopes)
  assert.ok(VOWEN_SCOPE_TOKENS.has('@stuie'))
  assert.ok(!VOWEN_SCOPE_TOKENS.has('socket'))

  assert.deepEqual(
    npmrcVowenSoakExcludeLines(),
    VOWEN_PACKAGE_PATTERNS.map(p => `min-release-age-exclude[]=${p}`),
  )

  assert.ok(UPDATE_PINNED_TOOLCHAIN.includes('oxlint'))
  assert.ok(ADMIN_UPDATE_TOOLCHAIN_PACKAGES.includes('vitest'))
  assert.ok(VOWEN_GITHUB_ORGS.includes('example-org'))
})

test('assertNoUnscopedWildcard accepts valid patterns and rejects unscoped wildcards', () => {
  assert.doesNotThrow(() =>
    assertNoUnscopedWildcard('valid-list', ['@scope/*', 'exact-pkg']),
  )

  assert.throws(
    () => assertNoUnscopedWildcard('test-list', ['@scope/*', 'socket-*']),
    /\[vowen-scopes\] test-list entry "socket-\*" is an unscoped wildcard/,
  )
})

test('isVowenSourcedRepository matches prefixed and bare GitHub org slugs case-insensitively', () => {
  assert.equal(isVowenSourcedRepository('github:example-org/vowen'), true)
  assert.equal(isVowenSourcedRepository('github:Example-Org/vowen'), true)
  assert.equal(isVowenSourcedRepository('example-org/vowen'), true)
  assert.equal(isVowenSourcedRepository('EXAMPLE-ORG/vowen'), true)

  assert.equal(isVowenSourcedRepository('github:other-org/vowen'), false)
  assert.equal(isVowenSourcedRepository('other-org/vowen'), false)
  assert.equal(isVowenSourcedRepository('no-slash-at-all'), false)
  assert.equal(isVowenSourcedRepository(''), false)
})

test('isVowenSourcedPackage matches scoped globs, exact unscoped names, and npm purls', () => {
  assert.equal(isVowenSourcedPackage('@stuie/vowen-bin'), true)
  assert.equal(isVowenSourcedPackage('pkg:npm/@stuie/vowen-bin@1.2.3'), true)
  assert.equal(isVowenSourcedPackage('pkg:npm/@stuie/vowen-bin'), true)
  assert.equal(isVowenSourcedPackage('socket'), true)
  assert.equal(isVowenSourcedPackage('sdxgen'), true)
  assert.equal(isVowenSourcedPackage('pkg:npm/socket@1.0.0'), true)
  assert.equal(isVowenSourcedPackage('pkg:npm/socket'), true)

  assert.equal(isVowenSourcedPackage('socket-evil'), false)
  assert.equal(isVowenSourcedPackage('@stuie'), false)
  assert.equal(isVowenSourcedPackage('@other/pkg'), false)
  assert.equal(isVowenSourcedPackage('pkg:npm/lodash@4.17.21'), false)
})

test('isVowenCargoPackage performs exact crate name matching', () => {
  for (const crate of VOWEN_CARGO_PACKAGES) {
    assert.equal(isVowenCargoPackage(crate), true)
  }

  assert.equal(isVowenCargoPackage('abitious-extra'), false)
  assert.equal(isVowenCargoPackage('serde'), false)
  assert.equal(isVowenCargoPackage(''), false)
})
