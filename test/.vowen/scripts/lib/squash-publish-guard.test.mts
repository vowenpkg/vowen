import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PLACEHOLDER_VERSION,
  publishedReleaseBlocksSquash,
  resolveFreezeBoundary,
} from '../../../../.vowen/scripts/lib/squash-publish-guard.mts'

test('publishedReleaseBlocksSquash returns undefined when version is missing or placeholder', () => {
  assert.equal(PLACEHOLDER_VERSION, '0.0.0')
  assert.equal(publishedReleaseBlocksSquash('cargo', undefined), undefined)
  assert.equal(publishedReleaseBlocksSquash('js', ''), undefined)
  assert.equal(
    publishedReleaseBlocksSquash('cargo', PLACEHOLDER_VERSION),
    undefined,
  )
  assert.equal(
    publishedReleaseBlocksSquash('npm', PLACEHOLDER_VERSION),
    undefined,
  )
})

test('publishedReleaseBlocksSquash identifies crates.io and npm publish blocks', () => {
  const cargoBlock = publishedReleaseBlocksSquash('cargo', '1.2.3')
  assert.deepEqual(cargoBlock, {
    __proto__: null,
    registry: 'crates.io',
    version: '1.2.3',
  })

  const jsBlock = publishedReleaseBlocksSquash('js', '0.1.0')
  assert.deepEqual(jsBlock, {
    __proto__: null,
    registry: 'npm',
    version: '0.1.0',
  })

  const npmBlock = publishedReleaseBlocksSquash('npm', '2.0.0')
  assert.deepEqual(npmBlock, {
    __proto__: null,
    registry: 'npm',
    version: '2.0.0',
  })
})

test('publishedReleaseBlocksSquash ignores non-registry publish profiles', () => {
  assert.equal(publishedReleaseBlocksSquash('binary', '1.0.0'), undefined)
  assert.equal(publishedReleaseBlocksSquash('none', '1.0.0'), undefined)
  assert.equal(publishedReleaseBlocksSquash(undefined, '1.0.0'), undefined)
})

test('resolveFreezeBoundary returns undefined when unpublished', () => {
  assert.equal(
    resolveFreezeBoundary({
      candidates: [{ sha: 'abc123', source: 'npm:pkg@0.0.0' }],
      headAncestry: new Map([['abc123', { distance: 1, isAncestor: true }]]),
      published: false,
    }),
    undefined,
  )
})

test('resolveFreezeBoundary selects the newest ancestor-verified candidate', () => {
  const sha = resolveFreezeBoundary({
    candidates: [
      { sha: undefined, source: 'npm:unreadable@1.0.0' },
      { sha: 'missing-ancestry', source: 'npm:unknown@1.0.0' },
      { sha: 'off-lineage', source: 'crate:side@1.0.0' },
      { sha: 'older-release', source: 'npm:core@1.0.0' },
      { sha: 'newest-release', source: 'npm:cli@2.0.0' },
      { sha: 'mid-release', source: 'crate:core@1.5.0' },
    ],
    headAncestry: new Map([
      ['off-lineage', { distance: 0, isAncestor: false }],
      ['older-release', { distance: 10, isAncestor: true }],
      ['newest-release', { distance: 2, isAncestor: true }],
      ['mid-release', { distance: 5, isAncestor: true }],
    ]),
    published: true,
  })
  assert.equal(sha, 'newest-release')
})

test('resolveFreezeBoundary throws loudly when published with no valid anchor', () => {
  assert.throws(
    () =>
      resolveFreezeBoundary({
        candidates: [
          { sha: undefined, source: 'npm:foo@1.0.0' },
          { sha: 'bad-sha', source: 'crate:bar@0.2.0' },
        ],
        headAncestry: new Map([
          ['bad-sha', { distance: 1, isAncestor: false }],
        ]),
        published: true,
      }),
    err => {
      assert(err instanceof Error)
      assert.match(err.message, /npm:foo@1\.0\.0, crate:bar@0\.2\.0/)
      assert.match(err.message, /no safe freeze boundary could be resolved/)
      return true
    },
  )

  assert.throws(
    () =>
      resolveFreezeBoundary({
        candidates: [],
        headAncestry: new Map(),
        published: true,
      }),
    err => {
      assert(err instanceof Error)
      assert.match(err.message, /candidate release anchors: \(none\)\./)
      return true
    },
  )
})
