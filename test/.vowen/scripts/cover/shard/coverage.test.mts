import assert from 'node:assert/strict'
import test from 'node:test'

import {
  selectShardCoverageReport,
  validateShardCoverageEntry,
} from '../../../../../.vowen/scripts/cover/shard/coverage.mts'
import type { ShardInventory } from '../../../../../.vowen/scripts/cover/shard/inventory.mts'

function makeCoverageEntry(filePath: string) {
  return {
    path: filePath,
    s: { '0': 1 },
    statementMap: {
      '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
    },
    f: { '0': 2 },
    fnMap: { '0': { name: 'fn', decl: {}, loc: {}, line: 1 } },
    b: { '0': [1, 0] },
    branchMap: { '0': { loc: {}, type: 'if', locations: [] } },
  }
}

function makeInventory(sources: Record<string, string>): ShardInventory {
  return {
    schemaVersion: 2,
    head: 'a'.repeat(40),
    runtime: { node: 'v22.0.0', platform: 'darwin', arch: 'arm64' },
    configs: {},
    sources,
    tests: {},
    expected: [],
  }
}

test('selectShardCoverageReport filters entries in inventory and rejects malformed reports', () => {
  const root = '/repo/root'
  const inventory = makeInventory({ 'src/keep.mts': 'hash-keep' })
  const keepEntry = makeCoverageEntry('/repo/root/src/keep.mts')
  const dropEntry = makeCoverageEntry('/repo/root/src/drop.mts')

  const selected = selectShardCoverageReport(
    JSON.stringify({
      '/repo/root/src/keep.mts': keepEntry,
      '/repo/root/src/drop.mts': dropEntry,
    }),
    { root, inventory },
  )

  assert.deepEqual(selected, {
    '/repo/root/src/keep.mts': keepEntry,
  })

  for (const nonObject of ['null', '[]', '"str"', '123']) {
    assert.throws(
      () => selectShardCoverageReport(nonObject, { root, inventory }),
      /Invalid coverage report\. Regenerate the shard report\./u,
    )
  }

  assert.throws(
    () =>
      selectShardCoverageReport(
        JSON.stringify({
          '/repo/root/src/keep.mts': makeCoverageEntry(
            '/repo/root/src/other.mts',
          ),
        }),
        { root, inventory },
      ),
    /Coverage report source does not match its selected inventory\./u,
  )
})

test('validateShardCoverageEntry accepts valid entries and rejects invalid structures', () => {
  const valid = makeCoverageEntry('/repo/root/src/a.mts')
  validateShardCoverageEntry(valid)

  for (const invalidEntry of [null, [], 'str', { path: 123 }]) {
    assert.throws(
      () => validateShardCoverageEntry(invalidEntry),
      /Invalid coverage source entry\./u,
    )
  }

  for (const missingKey of [
    's',
    'statementMap',
    'f',
    'fnMap',
    'b',
    'branchMap',
  ]) {
    const broken: Record<string, unknown> = {
      ...makeCoverageEntry('/repo/root/src/a.mts'),
    }
    broken[missingKey] = null
    assert.throws(
      () => validateShardCoverageEntry(broken),
      /Coverage counters or source maps are missing\./u,
    )
  }

  // Missing map entry for counter key
  assert.throws(
    () =>
      validateShardCoverageEntry({
        ...makeCoverageEntry('/repo/root/src/a.mts'),
        s: { '0': 1, '1': 0 },
      }),
    /Invalid coverage counters or source locations\./u,
  )

  // Invalid scalar hit count
  for (const badCount of [-1, 1.5, '1', null]) {
    assert.throws(
      () =>
        validateShardCoverageEntry({
          ...makeCoverageEntry('/repo/root/src/a.mts'),
          s: { '0': badCount },
        }),
      /Invalid coverage counters or source locations\./u,
    )
  }

  // Invalid branch hit counts
  for (const badBranch of [1, [-1, 0], [1, 1.5]]) {
    assert.throws(
      () =>
        validateShardCoverageEntry({
          ...makeCoverageEntry('/repo/root/src/a.mts'),
          b: { '0': badBranch },
        }),
      /Invalid coverage counters or source locations\./u,
    )
  }

  // Source map has extra key not in counters
  assert.throws(
    () =>
      validateShardCoverageEntry({
        ...makeCoverageEntry('/repo/root/src/a.mts'),
        statementMap: {
          '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
          '1': { start: { line: 2, column: 0 }, end: { line: 2, column: 5 } },
        },
      }),
    /Coverage counter and source map keys disagree\./u,
  )
})
