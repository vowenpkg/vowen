import assert from 'node:assert/strict'
import test from 'node:test'

import type { MeasuredFile } from '../../../../../../.vowen/scripts/test/budget/balance/input.mts'
import {
  planRecoveryShards,
  recoveryChecks,
  verifyShardInventory,
} from '../../../../../../.vowen/scripts/test/budget/balance/plan.mts'

test('planRecoveryShards balances files greedily with deterministic tie-breaking', () => {
  const files: MeasuredFile[] = [
    { name: 'b.test.ts', durationMs: 50, tests: 1 },
    { name: 'a.test.ts', durationMs: 50, tests: 2 },
    { name: 'c.test.ts', durationMs: 100, tests: 3 },
    { name: 'd.test.ts', durationMs: 30, tests: 1 },
  ]

  const shards = planRecoveryShards(files, 2)
  assert.equal(shards.length, 2)
  assert.deepEqual(shards[0], {
    index: 1,
    fileTimeMs: 130,
    files: [
      { name: 'c.test.ts', durationMs: 100, tests: 3 },
      { name: 'd.test.ts', durationMs: 30, tests: 1 },
    ],
  })
  assert.deepEqual(shards[1], {
    index: 2,
    fileTimeMs: 100,
    files: [
      { name: 'a.test.ts', durationMs: 50, tests: 2 },
      { name: 'b.test.ts', durationMs: 50, tests: 1 },
    ],
  })
})

test('planRecoveryShards validates shard count bounds', () => {
  const files: MeasuredFile[] = [
    { name: 'a.test.ts', durationMs: 10, tests: 1 },
  ]
  for (const invalidCount of [0, -1, 1.5, 2]) {
    assert.throws(
      () => planRecoveryShards(files, invalidCount),
      /Shard count must be a positive integer no greater than the file count/,
    )
  }
})

test('verifyShardInventory accepts complete unique shards and rejects duplicates or mismatches', () => {
  const a: MeasuredFile = { name: 'a.test.ts', durationMs: 10, tests: 1 }
  const b: MeasuredFile = { name: 'b.test.ts', durationMs: 20, tests: 2 }

  assert.doesNotThrow(() =>
    verifyShardInventory(
      [a, b],
      [
        { index: 1, fileTimeMs: 10, files: [a] },
        { index: 2, fileTimeMs: 20, files: [b] },
      ],
    ),
  )

  assert.throws(
    () =>
      verifyShardInventory(
        [a, a],
        [{ index: 1, fileTimeMs: 20, files: [a, a] }],
      ),
    /File identities must be unique/,
  )

  assert.throws(
    () =>
      verifyShardInventory([a, b], [{ index: 1, fileTimeMs: 10, files: [a] }]),
    /Every file must appear in exactly one shard/,
  )
})

test('recoveryChecks returns the documented diagnostic follow-up checks', () => {
  const checks = recoveryChecks()
  assert.deepEqual(
    checks.map(check => check.id),
    ['git-setup', 'repeated-scans', 'imports', 'shards', 'verify'],
  )
  for (const check of checks) {
    assert.ok(check.action.length > 0)
  }
})
