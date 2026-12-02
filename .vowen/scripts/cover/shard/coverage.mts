import type { CoverageFileFinal } from '../../util/coverage-merge.mts'
import type { ShardInventory } from './inventory.mts'
import { shardRelativePath } from './paths.mts'

export function selectShardCoverageReport(
  input: string,
  config: { root: string; inventory: ShardInventory },
): Record<string, CoverageFileFinal & { path: string }> {
  const report: unknown = JSON.parse(input)
  if (!record(report)) {
    throw new Error('Invalid coverage report. Regenerate the shard report.')
  }
  const selected: Record<string, CoverageFileFinal & { path: string }> = {}
  for (const [key, entry] of Object.entries(report)) {
    validateShardCoverageEntry(entry)
    const relative = shardRelativePath(config.root, key)
    if (shardRelativePath(config.root, entry.path) !== relative) {
      throw new Error(
        'Coverage report source does not match its selected inventory. Rerun collection from the recorded commit.',
      )
    }
    if (Object.hasOwn(config.inventory.sources, relative)) {
      selected[key] = entry
    }
  }
  return selected
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hitCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function validateShardCoverageEntry(
  value: unknown,
): asserts value is CoverageFileFinal & { path: string } {
  if (!record(value) || typeof value['path'] !== 'string') {
    throw new Error(
      'Invalid coverage source entry. Regenerate the shard report.',
    )
  }
  for (const [counters, locations, branch] of [
    ['s', 'statementMap', false],
    ['f', 'fnMap', false],
    ['b', 'branchMap', true],
  ] as const) {
    const counts = value[counters]
    const maps = value[locations]
    if (!record(counts) || !record(maps)) {
      throw new Error(
        'Coverage counters or source maps are missing. Regenerate the shard report.',
      )
    }
    for (const [key, count] of Object.entries(counts)) {
      if (
        !record(maps[key]) ||
        !(branch
          ? Array.isArray(count) && count.every(hitCount)
          : hitCount(count))
      ) {
        throw new Error(
          'Invalid coverage counters or source locations. Regenerate the shard report.',
        )
      }
    }
    if (Object.keys(counts).length !== Object.keys(maps).length) {
      throw new Error(
        'Coverage counter and source map keys disagree. Regenerate the shard report.',
      )
    }
  }
}
