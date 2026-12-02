import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  discoverEmptyCoveragePartitions,
  parseCoveragePartitions,
  readCoverageShardEmptyPartitions,
  serializeCoveragePartitions,
} from '../../../../../.vowen/scripts/cover/shard/partitions.mts'

function restoreEnv(t: test.TestContext, keys: readonly string[]): void {
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('parseCoveragePartitions handles empty strings and valid partition lists', () => {
  assert.deepEqual(parseCoveragePartitions(''), [])
  assert.deepEqual(
    parseCoveragePartitions('fast.main,mid.isolated,slow.main'),
    [
      { __proto__: null, lane: 'fast', suite: 'main' },
      { __proto__: null, lane: 'mid', suite: 'isolated' },
      { __proto__: null, lane: 'slow', suite: 'main' },
    ],
  )
})

test('parseCoveragePartitions rejects invalid formats and duplicates', () => {
  for (const invalid of [
    'fast',
    'fast.main.extra',
    'other.main',
    'fast.other',
  ]) {
    assert.throws(
      () => parseCoveragePartitions(invalid),
      /Invalid coverage shard partition:/u,
    )
  }
  assert.throws(
    () => parseCoveragePartitions('fast.main,fast.main'),
    /Duplicate coverage shard partition: fast\.main\./u,
  )
})

test('readCoverageShardEmptyPartitions reads env only when report dir is set', t => {
  restoreEnv(t, [
    'VOWEN_COVER_SHARD_REPORT_DIR',
    'VOWEN_COVER_EMPTY_SHARD_PARTITIONS',
  ])

  delete process.env['VOWEN_COVER_SHARD_REPORT_DIR']
  delete process.env['VOWEN_COVER_EMPTY_SHARD_PARTITIONS']
  assert.equal(readCoverageShardEmptyPartitions(), undefined)

  process.env['VOWEN_COVER_SHARD_REPORT_DIR'] = '.cache/vowen/shard'
  assert.deepEqual(readCoverageShardEmptyPartitions(), [])

  process.env['VOWEN_COVER_EMPTY_SHARD_PARTITIONS'] = 'mid.main,slow.isolated'
  assert.deepEqual(readCoverageShardEmptyPartitions(), [
    { __proto__: null, lane: 'mid', suite: 'main' },
    { __proto__: null, lane: 'slow', suite: 'isolated' },
  ])
})

test('serializeCoveragePartitions serializes valid lists and rejects invalid or duplicate entries', () => {
  assert.equal(serializeCoveragePartitions([]), '')
  assert.equal(
    serializeCoveragePartitions([
      { lane: 'fast', suite: 'main' },
      { lane: 'slow', suite: 'isolated' },
    ]),
    'fast.main,slow.isolated',
  )

  assert.throws(
    () =>
      serializeCoveragePartitions([{ lane: 'bad' as 'fast', suite: 'main' }]),
    /Invalid or duplicate coverage shard partition: bad\.main\./u,
  )
  assert.throws(
    () =>
      serializeCoveragePartitions([{ lane: 'fast', suite: 'bad' as 'main' }]),
    /Invalid or duplicate coverage shard partition: fast\.bad\./u,
  )
  assert.throws(
    () =>
      serializeCoveragePartitions([
        { lane: 'fast', suite: 'main' },
        { lane: 'fast', suite: 'main' },
      ]),
    /Invalid or duplicate coverage shard partition: fast\.main\./u,
  )
})

test('discoverEmptyCoveragePartitions filters populated partitions and validates discovered names', () => {
  assert.deepEqual(
    discoverEmptyCoveragePartitions({
      assigned: [
        { lane: 'fast', suite: 'main' },
        { lane: 'slow', suite: 'main' },
      ],
      isolatedEnabled: false,
    }),
    [{ __proto__: null, lane: 'mid', suite: 'main' }],
  )

  assert.deepEqual(
    discoverEmptyCoveragePartitions({
      assigned: [
        { lane: 'fast', suite: 'main' },
        { lane: 'fast', suite: 'isolated' },
        { lane: 'mid', suite: 'main' },
      ],
      isolatedEnabled: true,
    }),
    [
      { __proto__: null, lane: 'mid', suite: 'isolated' },
      { __proto__: null, lane: 'slow', suite: 'main' },
      { __proto__: null, lane: 'slow', suite: 'isolated' },
    ],
  )

  assert.throws(
    () =>
      discoverEmptyCoveragePartitions({
        assigned: [{ lane: 'bad', suite: 'main' }],
        isolatedEnabled: false,
      }),
    /Invalid discovered coverage partition: bad\.main\./u,
  )
  assert.throws(
    () =>
      discoverEmptyCoveragePartitions({
        assigned: [{ lane: 'fast', suite: 'bad' }],
        isolatedEnabled: false,
      }),
    /Invalid discovered coverage partition: fast\.bad\./u,
  )
})
