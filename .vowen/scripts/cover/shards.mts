import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { validateShardCoverageEntry } from './shard/coverage.mts'
import { mergeFileFinal } from '../util/coverage-merge.mts'
import type { CoverageFileFinal } from '../util/coverage-merge.mts'
import { shardBytesHash, verifyShardInventory } from './shard/inventory.mts'
import type { ShardInventory } from './shard/inventory.mts'
import {
  shardRelativePath,
  shardTestIdentity,
  shardTestKey,
} from './shard/paths.mts'
import type { ShardTestIdentity } from './shard/paths.mts'

export type ShardCoverageTiers = Record<
  'main' | 'isolated' | 'children',
  Record<string, CoverageFileFinal>
>

export interface ShardReceipt {
  version: 2
  sourceRoot: string
  inventory: ShardInventory
  shard: { index: number; count: number }
  planned: ShardTestIdentity[]
  executed: ShardTestIdentity[]
  status: 'passed'
  budgetPassed: true
  childrenComplete: true
  reports: Array<{ path: string; tier: string; hash: string }>
}

function assertShardNumber(shard: { index: number; count: number }): void {
  if (
    !Number.isSafeInteger(shard.index) ||
    !Number.isSafeInteger(shard.count) ||
    shard.index < 1 ||
    shard.index > shard.count
  ) {
    throw new Error(
      'Invalid coverage shard index/count. Expected 1 <= index <= count. Fix the collection arguments.',
    )
  }
}

function identitySet(
  root: string,
  identities: ShardTestIdentity[],
): Set<string> {
  const keys = identities.map(identity => {
    if (
      !identity ||
      !['lane', 'suite', 'project', 'pool', 'file'].every(
        key => typeof identity[key as keyof ShardTestIdentity] === 'string',
      )
    ) {
      throw new Error(
        'Invalid coverage test identity. Regenerate the shard receipt.',
      )
    }
    return shardTestKey(shardTestIdentity({ ...identity, root }))
  })
  const result = new Set(keys)
  if (result.size !== keys.length) {
    throw new Error(
      'Duplicate coverage test identity. Regenerate the shard assignment.',
    )
  }
  return result
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  return left.size === right.size && [...left].every(key => right.has(key))
}

function reportBytes(artifactDir: string, reportPath: string): Buffer {
  const root = path.resolve(artifactDir)
  const relative = shardRelativePath(root, reportPath)
  const full = path.resolve(root, relative)
  shardRelativePath(realpathSync(root), realpathSync(full))
  return readFileSync(full)
}

export function writeShardReceipt(config: {
  root: string
  artifactDir: string
  inventory: ShardInventory
  shard: { index: number; count: number }
  planned: ShardTestIdentity[]
  executed: ShardTestIdentity[]
  reports: Array<{ path: string; tier: string }>
  status: string
  budgetPassed: boolean
  childrenComplete: boolean
}): string {
  assertShardNumber(config.shard)
  verifyShardInventory({ root: config.root, inventory: config.inventory })
  if (
    config.status !== 'passed' ||
    !config.budgetPassed ||
    !config.childrenComplete
  ) {
    throw new Error(
      'Incomplete coverage shard. Tests, budgets and child capture must pass before writing a success receipt.',
    )
  }
  const planned = identitySet(config.root, config.planned)
  const executed = identitySet(config.root, config.executed)
  const expected = identitySet(config.root, config.inventory.expected)
  if (
    !sameSet(planned, executed) ||
    [...planned].some(key => !expected.has(key))
  ) {
    throw new Error(
      'Coverage shard test corpus mismatch. Expected every planned test exactly once. Rerun collection.',
    )
  }
  if (planned.size > 0 && config.reports.length === 0) {
    throw new Error(
      'Coverage shard reports missing. Collect reports for every executed suite.',
    )
  }
  mkdirSync(config.artifactDir, { recursive: true })
  const reports = config.reports.map(report => ({
    __proto__: null,
    path: shardRelativePath(config.artifactDir, report.path),
    tier: report.tier,
    hash: shardBytesHash(reportBytes(config.artifactDir, report.path)),
  }))
  const receipt: ShardReceipt = {
    version: 2,
    sourceRoot: path.resolve(config.root),
    inventory: config.inventory,
    shard: config.shard,
    planned: config.planned,
    executed: config.executed,
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
    reports,
  }
  const receiptPath = path.join(config.artifactDir, 'receipt.json')
  writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`)
  return receiptPath
}

function readReceipt(receiptPath: string): ShardReceipt {
  const parsed = JSON.parse(
    readFileSync(receiptPath, 'utf8'),
  ) as Partial<ShardReceipt> | null
  if (
    !parsed ||
    parsed.version !== 2 ||
    typeof parsed.sourceRoot !== 'string' ||
    !parsed.inventory ||
    !parsed.shard ||
    !Array.isArray(parsed.planned) ||
    !Array.isArray(parsed.executed) ||
    !Array.isArray(parsed.reports) ||
    parsed.status !== 'passed' ||
    parsed.budgetPassed !== true ||
    parsed.childrenComplete !== true
  ) {
    throw new Error(
      'Invalid or unsuccessful coverage shard receipt. Rerun its collection job.',
    )
  }
  assertShardNumber(parsed.shard)
  return parsed as ShardReceipt
}

function mergeShardReports(config: {
  root: string
  receiptPath: string
  receipt: ShardReceipt
  inventory: ShardInventory
  coverageByTier: ShardCoverageTiers
}): void {
  const expectedTiers = new Set(
    config.receipt.planned.map(identity => identity.suite),
  )
  const presentTiers = new Set(
    config.receipt.reports.map(report => report?.tier),
  )
  if ([...expectedTiers].some(tier => !presentTiers.has(tier))) {
    throw new Error(
      'Coverage shard tier report missing. Collect every executed suite report before aggregation.',
    )
  }
  const seen = new Set<string>()
  for (const report of config.receipt.reports) {
    if (
      !report ||
      typeof report.path !== 'string' ||
      !['main', 'isolated', 'children'].includes(report.tier) ||
      typeof report.hash !== 'string' ||
      seen.has(report.path)
    ) {
      throw new Error(
        'Invalid or duplicate coverage report descriptor. Rerun shard collection.',
      )
    }
    seen.add(report.path)
    const bytes = reportBytes(path.dirname(config.receiptPath), report.path)
    if (shardBytesHash(bytes) !== report.hash) {
      throw new Error(
        'Coverage report hash mismatch. Download the original shard artifact again.',
      )
    }
    const entries = JSON.parse(bytes.toString('utf8')) as Record<
      string,
      CoverageFileFinal & { path?: string | undefined }
    >
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      throw new Error('Invalid coverage report object. Rerun shard collection.')
    }
    for (const [key, entry] of Object.entries(entries)) {
      validateShardCoverageEntry(entry)
      const relative = shardRelativePath(config.receipt.sourceRoot, key)
      if (
        shardRelativePath(config.receipt.sourceRoot, entry.path) !== relative ||
        !Object.hasOwn(config.inventory.sources, relative)
      ) {
        throw new Error(
          'Coverage report source does not match its selected inventory. Rerun collection from the recorded commit.',
        )
      }
      const destination = path.resolve(config.root, relative)
      const tier =
        config.coverageByTier[report.tier as keyof ShardCoverageTiers]
      tier[destination] = mergeFileFinal(tier[destination], {
        ...entry,
        path: destination,
      } as CoverageFileFinal)
    }
  }
}

export function reusableCoverageShard(config: {
  root: string
  inventory: ShardInventory
  shard: { index: number; count: number }
  planned: ShardTestIdentity[]
  receiptPath: string
}): boolean {
  try {
    verifyShardInventory({ root: config.root, inventory: config.inventory })
    const receipt = readReceipt(config.receiptPath)
    if (
      path.resolve(receipt.sourceRoot) !== path.resolve(config.root) ||
      receipt.shard.index !== config.shard.index ||
      receipt.shard.count !== config.shard.count ||
      JSON.stringify(receipt.inventory) !== JSON.stringify(config.inventory) ||
      !sameSet(
        identitySet(config.root, receipt.planned),
        identitySet(config.root, config.planned),
      ) ||
      !sameSet(
        identitySet(config.root, receipt.planned),
        identitySet(config.root, receipt.executed),
      )
    )
      return false
    const coverageByTier: ShardCoverageTiers = {
      main: Object.create(null),
      isolated: Object.create(null),
      children: Object.create(null),
    }
    mergeShardReports({
      root: config.root,
      receiptPath: config.receiptPath,
      receipt,
      inventory: config.inventory,
      coverageByTier,
    })
    return true
  } catch {
    return false
  }
}

export function validateShardReceipts(config: {
  root: string
  inventory: ShardInventory
  shardCount: number
  receiptPaths: string[]
}): {
  coverage: Record<string, CoverageFileFinal>
  coverageByTier: ShardCoverageTiers
  executed: ShardTestIdentity[]
} {
  verifyShardInventory({ root: config.root, inventory: config.inventory })
  assertShardNumber({ index: 1, count: config.shardCount })
  if (config.receiptPaths.length !== config.shardCount) {
    throw new Error(
      'Missing coverage shards. Download every expected shard before the aggregate gate.',
    )
  }
  const indexes = new Set<number>()
  const executed: ShardTestIdentity[] = []
  const coverageByTier: ShardCoverageTiers = {
    main: Object.create(null),
    isolated: Object.create(null),
    children: Object.create(null),
  }
  for (const receiptPath of config.receiptPaths) {
    const receipt = readReceipt(receiptPath)
    if (
      receipt.shard.count !== config.shardCount ||
      indexes.has(receipt.shard.index) ||
      JSON.stringify(receipt.inventory) !== JSON.stringify(config.inventory)
    ) {
      throw new Error(
        'Coverage shards disagree on commit, inputs or membership. Collect every shard from the same commit and configuration.',
      )
    }
    indexes.add(receipt.shard.index)
    if (
      !sameSet(
        identitySet(receipt.sourceRoot, receipt.planned),
        identitySet(receipt.sourceRoot, receipt.executed),
      ) ||
      (receipt.planned.length > 0 && receipt.reports.length === 0)
    ) {
      throw new Error(
        'Coverage shard execution is incomplete. Rerun its collection job.',
      )
    }
    executed.push(
      ...receipt.executed.map(identity =>
        shardTestIdentity({ ...identity, root: receipt.sourceRoot }),
      ),
    )
    mergeShardReports({
      root: config.root,
      receiptPath,
      receipt,
      inventory: config.inventory,
      coverageByTier,
    })
  }
  if (
    !sameSet(
      identitySet(config.root, executed),
      identitySet(config.root, config.inventory.expected),
    )
  ) {
    throw new Error(
      'Coverage shard union does not equal the full test corpus. Regenerate shard assignments and rerun all collectors.',
    )
  }
  const coverage: Record<string, CoverageFileFinal> = Object.create(null)
  for (const tier of [coverageByTier.main, coverageByTier.isolated]) {
    for (const [key, entry] of Object.entries(tier)) {
      coverage[key] = mergeFileFinal(coverage[key], entry)
    }
  }
  return { coverage, coverageByTier, executed }
}
