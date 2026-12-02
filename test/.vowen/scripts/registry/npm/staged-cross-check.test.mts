import assert from 'node:assert/strict'
import test from 'node:test'

import {
  type StagedVersion,
  compareStagedVersions,
  stagedVersionsAgree,
} from '../../../../../.vowen/scripts/registry/npm/staged-cross-check.mts'

test('compareStagedVersions reports empty diffs for matching or empty sets', () => {
  assert.deepEqual(compareStagedVersions([], []), {
    onlyInA: [],
    onlyInB: [],
  })

  const a: StagedVersion[] = [
    { packageName: '@example/pkg', version: '1.0.0' },
    { packageName: 'unscoped', version: '2.1.0' },
  ]
  const b: StagedVersion[] = [
    { packageName: 'unscoped', version: '2.1.0' },
    { packageName: '@example/pkg', version: '1.0.0' },
  ]

  assert.deepEqual(compareStagedVersions(a, b), {
    onlyInA: [],
    onlyInB: [],
  })
})

test('compareStagedVersions separates entries present only in A or only in B', () => {
  const a: StagedVersion[] = [
    { packageName: '@example/pkg', version: '1.0.0' },
    { packageName: 'only-a', version: '0.1.0' },
    { packageName: 'shared', version: '1.2.3' },
  ]
  const b: StagedVersion[] = [
    { packageName: '@example/pkg', version: '1.0.1' },
    { packageName: 'only-b', version: '0.2.0' },
    { packageName: 'shared', version: '1.2.3' },
  ]

  assert.deepEqual(compareStagedVersions(a, b), {
    onlyInA: [
      { packageName: '@example/pkg', version: '1.0.0' },
      { packageName: 'only-a', version: '0.1.0' },
    ],
    onlyInB: [
      { packageName: '@example/pkg', version: '1.0.1' },
      { packageName: 'only-b', version: '0.2.0' },
    ],
  })
})

test('stagedVersionsAgree returns true iff both reads contain the same package-version pairs', () => {
  assert.equal(stagedVersionsAgree([], []), true)
  assert.equal(
    stagedVersionsAgree(
      [
        { packageName: '@example/a', version: '1.0.0' },
        { packageName: 'b', version: '2.0.0' },
      ],
      [
        { packageName: 'b', version: '2.0.0' },
        { packageName: '@example/a', version: '1.0.0' },
      ],
    ),
    true,
  )

  // Extra entry in A only.
  assert.equal(
    stagedVersionsAgree([{ packageName: '@example/a', version: '1.0.0' }], []),
    false,
  )

  // Extra entry in B only.
  assert.equal(
    stagedVersionsAgree([], [{ packageName: '@example/a', version: '1.0.0' }]),
    false,
  )

  // Version mismatch for same package.
  assert.equal(
    stagedVersionsAgree(
      [{ packageName: '@example/a', version: '1.0.0' }],
      [{ packageName: '@example/a', version: '1.0.1' }],
    ),
    false,
  )
})
