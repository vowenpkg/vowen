import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  captureShardInventory,
  shardBytesHash,
  shardInventoryFiles,
  verifyShardInventory,
} from '../../../../../.vowen/scripts/cover/shard/inventory.mts'

function makeTempRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shard-inventory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('shardBytesHash produces deterministic sha256 hex for string and Uint8Array', () => {
  const fromString = shardBytesHash('hello')
  const fromBytes = shardBytesHash(new TextEncoder().encode('hello'))
  assert.equal(fromString, fromBytes)
  assert.match(fromString, /^[a-f0-9]{64}$/u)
})

test('shardInventoryFiles hashes sorted files and rejects symlinks escaping root', t => {
  const root = makeTempRoot(t)
  const outside = makeTempRoot(t)
  mkdirSync(path.join(root, 'src'), { recursive: true })
  writeFileSync(path.join(root, 'src/b.mts'), 'export const b = 2\n')
  writeFileSync(path.join(root, 'src/a.mts'), 'export const a = 1\n')

  const hashes = shardInventoryFiles({
    root,
    files: [path.join(root, 'src/b.mts'), 'src/a.mts'],
  })
  assert.deepEqual(Object.keys(hashes), ['src/a.mts', 'src/b.mts'])
  assert.equal(hashes['src/a.mts'], shardBytesHash('export const a = 1\n'))

  writeFileSync(path.join(outside, 'secret.mts'), 'secret')
  symlinkSync(
    path.join(outside, 'secret.mts'),
    path.join(root, 'src/escape.mts'),
  )
  assert.throws(
    () => shardInventoryFiles({ root, files: ['src/escape.mts'] }),
    /Invalid coverage shard path:/u,
  )
})

test('captureShardInventory and verifyShardInventory validate commits, duplicates, runtime, and mutations', t => {
  const root = makeTempRoot(t)
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'test'), { recursive: true })
  writeFileSync(path.join(root, 'vitest.config.mts'), 'export default {}\n')
  writeFileSync(path.join(root, 'src/mod.mts'), 'export const x = 1\n')
  writeFileSync(path.join(root, 'test/mod.test.mts'), 'test()\n')

  const head40 = 'a1b2c3d4'.repeat(5)
  const head64 = 'f0e1d2c3'.repeat(8)

  assert.throws(
    () =>
      captureShardInventory({
        root,
        head: 'not-a-sha',
        configFiles: [],
        sourceFiles: [],
        expected: [],
      }),
    /Invalid coverage shard commit\./u,
  )

  assert.throws(
    () =>
      captureShardInventory({
        root,
        head: head40,
        configFiles: [],
        sourceFiles: [],
        expected: [
          {
            lane: 'fast',
            suite: 'main',
            project: 'unit',
            pool: 'forks',
            file: 'test/mod.test.mts',
          },
          {
            lane: 'fast',
            suite: 'main',
            project: 'unit',
            pool: 'forks',
            file: path.join(root, 'test/mod.test.mts'),
          },
        ],
      }),
    /Duplicate expected coverage tests\./u,
  )

  const explicitRuntime = captureShardInventory({
    root,
    head: head64,
    configFiles: ['vitest.config.mts'],
    sourceFiles: ['src/mod.mts'],
    expected: [
      {
        lane: 'fast',
        suite: 'main',
        project: 'unit',
        pool: 'forks',
        file: 'test/mod.test.mts',
      },
    ],
    runtime: { node: 'v22.1.0', platform: 'linux', arch: 'x64' },
  })
  assert.deepEqual(explicitRuntime.runtime, {
    node: 'v22.1.0',
    platform: 'linux',
    arch: 'x64',
  })

  const inventory = captureShardInventory({
    root,
    head: head40,
    configFiles: ['vitest.config.mts'],
    sourceFiles: ['src/mod.mts'],
    expected: [
      {
        lane: 'mid',
        suite: 'main',
        project: 'unit',
        pool: 'forks',
        file: 'test/mod.test.mts',
      },
      {
        lane: 'fast',
        suite: 'main',
        project: 'unit',
        pool: 'forks',
        file: 'test/mod.test.mts',
      },
    ],
  })

  assert.deepEqual(inventory.runtime, {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  })
  assert.equal(inventory.expected[0]?.lane, 'fast')
  assert.equal(inventory.expected[1]?.lane, 'mid')

  verifyShardInventory({ root, inventory })

  writeFileSync(path.join(root, 'src/mod.mts'), 'export const x = 2\n')
  assert.throws(
    () => verifyShardInventory({ root, inventory }),
    /Coverage shard inputs changed during execution\./u,
  )
})
