import crypto from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { shardRelativePath, shardTestIdentity, shardTestKey } from './paths.mts'
import type { ShardTestIdentity } from './paths.mts'

export interface ShardInventory {
  schemaVersion: 2
  head: string
  runtime: { node: string; platform: string; arch: string }
  configs: Record<string, string>
  sources: Record<string, string>
  tests: Record<string, string>
  expected: ShardTestIdentity[]
}

export function shardBytesHash(bytes: Uint8Array | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

export function shardInventoryFiles(config: {
  root: string
  files: string[]
}): Record<string, string> {
  const root = path.resolve(config.root)
  const entries = new Map<string, string>()
  for (const file of config.files) {
    const relative = shardRelativePath(root, file)
    const full = path.resolve(root, relative)
    shardRelativePath(realpathSync(root), realpathSync(full))
    entries.set(relative, shardBytesHash(readFileSync(full)))
  }
  return Object.fromEntries(
    [...entries].toSorted(([left], [right]) => left.localeCompare(right)),
  )
}

export function captureShardInventory(config: {
  root: string
  head: string
  configFiles: string[]
  sourceFiles: string[]
  expected: ShardTestIdentity[]
  runtime?:
    | {
        node?: string | undefined
        platform?: string | undefined
        arch?: string | undefined
      }
    | undefined
}): ShardInventory {
  if (!/^[a-f\d]{40}(?:[a-f\d]{24})?$/u.test(config.head)) {
    throw new Error(
      'Invalid coverage shard commit. Expected a full commit SHA. Resolve HEAD before collection.',
    )
  }
  const expected = config.expected
    .map(identity => shardTestIdentity({ ...identity, root: config.root }))
    .toSorted((left, right) =>
      shardTestKey(left).localeCompare(shardTestKey(right)),
    )
  if (new Set(expected.map(shardTestKey)).size !== expected.length) {
    throw new Error(
      'Duplicate expected coverage tests. Fix project and lane discovery before collection.',
    )
  }
  return {
    schemaVersion: 2,
    head: config.head,
    runtime: {
      node: config.runtime?.node ?? process.version,
      platform: config.runtime?.platform ?? process.platform,
      arch: config.runtime?.arch ?? process.arch,
    },
    configs: shardInventoryFiles({
      root: config.root,
      files: config.configFiles,
    }),
    sources: shardInventoryFiles({
      root: config.root,
      files: config.sourceFiles,
    }),
    tests: shardInventoryFiles({
      root: config.root,
      files: expected.map(identity => identity.file),
    }),
    expected,
  }
}

export function verifyShardInventory(config: {
  root: string
  inventory: ShardInventory
}): void {
  const current = captureShardInventory({
    root: config.root,
    head: config.inventory.head,
    configFiles: Object.keys(config.inventory.configs),
    sourceFiles: Object.keys(config.inventory.sources),
    expected: config.inventory.expected,
  })
  if (JSON.stringify(current) !== JSON.stringify(config.inventory)) {
    throw new Error(
      'Coverage shard inputs changed during execution. Restore the recorded commit and rerun collection.',
    )
  }
}
