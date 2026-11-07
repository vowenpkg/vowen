import type { TestLane } from '../../constants/test-budget.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export type CoverageSuite = 'main' | 'isolated'

export interface CoveragePartition {
  lane: TestLane
  suite: CoverageSuite
}

const lanes: readonly TestLane[] = ['fast', 'mid', 'slow']
const suites: readonly CoverageSuite[] = ['main', 'isolated']

export function parseCoveragePartitions(value: string): CoveragePartition[] {
  if (value === '') {
    return []
  }
  const seen = new Set<string>()
  return value.split(',').map(partition => {
    const parts = partition.split('.')
    const { 0: lane, 1: suite, 2: extra } = parts
    if (
      extra !== undefined ||
      !lanes.includes(lane as TestLane) ||
      !suites.includes(suite as CoverageSuite)
    ) {
      throw new Error(
        `Invalid coverage shard partition: ${partition}. Expected lane.suite using fast, mid, slow and main, isolated.`,
      )
    }
    const key = `${lane}.${suite}`
    if (seen.has(key)) {
      throw new Error(`Duplicate coverage shard partition: ${key}.`)
    }
    seen.add(key)
    return {
      __proto__: null,
      lane: lane as TestLane,
      suite: suite as CoverageSuite,
    }
  })
}

export function readCoverageShardEmptyPartitions():
  | CoveragePartition[]
  | undefined {
  return getEnvValue('KEEL_COVER_SHARD_REPORT_DIR')
    ? parseCoveragePartitions(
        getEnvValue('KEEL_COVER_EMPTY_SHARD_PARTITIONS') ?? '',
      )
    : undefined
}

export function serializeCoveragePartitions(
  partitions: readonly CoveragePartition[],
): string {
  const seen = new Set<string>()
  for (let i = 0, { length } = partitions; i < length; i += 1) {
    const partition = partitions[i]!
    const key = `${partition.lane}.${partition.suite}`
    if (
      !lanes.includes(partition.lane) ||
      !suites.includes(partition.suite) ||
      seen.has(key)
    ) {
      throw new Error(`Invalid or duplicate coverage shard partition: ${key}.`)
    }
    seen.add(key)
  }
  return partitions.map(({ lane, suite }) => `${lane}.${suite}`).join(',')
}

export function discoverEmptyCoveragePartitions(config: {
  assigned: ReadonlyArray<{ lane: string; suite: string }>
  isolatedEnabled: boolean
}): CoveragePartition[] {
  const { assigned, isolatedEnabled } = {
    __proto__: null,
    ...config,
  } as typeof config
  const populated = new Set<string>()
  for (const { lane, suite } of assigned) {
    if (
      !lanes.includes(lane as TestLane) ||
      !suites.includes(suite as CoverageSuite)
    ) {
      throw new Error(
        `Invalid discovered coverage partition: ${lane}.${suite}.`,
      )
    }
    populated.add(`${lane}.${suite}`)
  }
  const enabledSuites: readonly CoverageSuite[] = isolatedEnabled
    ? ['main', 'isolated']
    : ['main']
  return lanes.flatMap(lane =>
    enabledSuites
      .filter(suite => !populated.has(`${lane}.${suite}`))
      .map(suite => ({ __proto__: null, lane, suite })),
  )
}
