import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  reusableCoverageShard,
  writeShardReceipt,
} from '../../.vowen/scripts/cover/shards.mts'
import {
  captureShardInventory,
  shardBytesHash,
} from '../../.vowen/scripts/cover/shard/inventory.mts'
import { coverageShardReuseSummary } from '../../.vowen/scripts/cover/shard/gate.mts'
import { parseCoverageShardArgs } from '../../.vowen/scripts/cover/shard/run.mts'
import type { ShardTestIdentity } from '../../.vowen/scripts/cover/shard/paths.mts'

function fixture() {
  const root = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-coverage-shard-reuse-'),
  )
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'test'), { recursive: true })
  writeFileSync(path.join(root, 'config.json'), '{}\n')
  writeFileSync(
    path.join(root, 'src', 'module.mts'),
    'export const value = 1\n',
  )
  writeFileSync(
    path.join(root, 'test', 'module.test.mts'),
    'test("module", () => {})\n',
  )
  const identity: ShardTestIdentity = {
    lane: 'fast',
    suite: 'main',
    project: 'unit',
    pool: 'threads',
    file: 'test/module.test.mts',
  }
  const inventory = captureShardInventory({
    root,
    head: 'a'.repeat(40),
    configFiles: ['config.json'],
    sourceFiles: ['src/module.mts'],
    expected: [identity],
  })
  const artifactDir = path.join(root, '.cache', 'vowen', 'coverage-shards', '1')
  mkdirSync(artifactDir, { recursive: true })
  writeFileSync(path.join(artifactDir, 'coverage-final.main.json'), '{}\n')
  const refreshed = writeShardReceipt({
    root,
    artifactDir,
    inventory,
    shard: { index: 1, count: 1 },
    planned: [identity],
    executed: [identity],
    reports: [{ path: 'coverage-final.main.json', tier: 'main' }],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })
  return { root, inventory, identity, artifactDir, receiptPath: refreshed }
}

test('reuses a shard only while its inventory and report hash match', () => {
  const state = fixture()
  try {
    const config = {
      root: state.root,
      inventory: state.inventory,
      shard: { index: 1, count: 1 },
      planned: [state.identity],
      receiptPath: state.receiptPath,
    }
    assert.equal(reusableCoverageShard(config), true)
    writeFileSync(
      path.join(state.artifactDir, 'coverage-final.main.json'),
      '{"changed":true}\n',
    )
    assert.equal(reusableCoverageShard(config), false)
  } finally {
    rmSync(state.root, { recursive: true, force: true })
  }
})

test('supports an explicit fresh shard collection', () => {
  assert.deepEqual(parseCoverageShardArgs(['--shard=2/4', '--force-fresh']), {
    index: 2,
    count: 4,
    forceFresh: true,
  })
  assert.equal(parseCoverageShardArgs(['--shard=2/4']).forceFresh, false)
  assert.throws(() => parseCoverageShardArgs(['--shard=2/4', '--unknown']))
})

test('reports reused evidence only when its receipt hash and source head match', () => {
  const state = fixture()
  try {
    assert.deepEqual(
      coverageShardReuseSummary({
        root: state.root,
        count: 1,
        sourceHead: 'a'.repeat(40),
      }),
      [{ index: 1, status: 'executed' }],
    )
    const receiptBytes = readFileSync(state.receiptPath)
    writeFileSync(
      path.join(state.artifactDir, 'reuse.json'),
      JSON.stringify({
        schemaVersion: 1,
        status: 'reused',
        reusedAt: '2026-11-17T00:00:00.000Z',
        sourceHead: 'a'.repeat(40),
        receiptSha256: shardBytesHash(receiptBytes),
        shard: { index: 1, count: 1 },
      }),
    )
    assert.deepEqual(
      coverageShardReuseSummary({
        root: state.root,
        count: 1,
        sourceHead: 'a'.repeat(40),
      }),
      [
        {
          index: 1,
          status: 'reused',
          originalHead: 'a'.repeat(40),
          reusedAt: '2026-11-17T00:00:00.000Z',
        },
      ],
    )
    assert.throws(
      () =>
        coverageShardReuseSummary({
          root: state.root,
          count: 1,
          sourceHead: 'b'.repeat(40),
        }),
      /Invalid reused coverage shard marker/,
    )
  } finally {
    rmSync(state.root, { recursive: true, force: true })
  }
})

test('rejects reuse when the current source inventory changed', () => {
  const state = fixture()
  try {
    const current = captureShardInventory({
      root: state.root,
      head: 'a'.repeat(40),
      configFiles: ['config.json'],
      sourceFiles: ['src/module.mts'],
      expected: [state.identity],
    })
    writeFileSync(
      path.join(state.root, 'src', 'module.mts'),
      'export const value = 2\n',
    )
    assert.equal(
      reusableCoverageShard({
        root: state.root,
        inventory: current,
        shard: { index: 1, count: 1 },
        planned: [state.identity],
        receiptPath: state.receiptPath,
      }),
      false,
    )
  } finally {
    rmSync(state.root, { recursive: true, force: true })
  }
})

test('rejects reuse when runtime, platform, or architecture changed', () => {
  const state = fixture()
  try {
    const otherRuntime = captureShardInventory({
      root: state.root,
      head: 'a'.repeat(40),
      configFiles: ['config.json'],
      sourceFiles: ['src/module.mts'],
      expected: [state.identity],
      runtime: {
        node: 'v99.0.0',
        platform: process.platform,
        arch: process.arch,
      },
    })
    assert.equal(
      reusableCoverageShard({
        root: state.root,
        inventory: otherRuntime,
        shard: { index: 1, count: 1 },
        planned: [state.identity],
        receiptPath: state.receiptPath,
      }),
      false,
    )
  } finally {
    rmSync(state.root, { recursive: true, force: true })
  }
})
