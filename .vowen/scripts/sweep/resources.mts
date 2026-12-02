import { runResourceSweep } from '../process/resource-sweep.mts'

import type {
  ResourceSweepOptions,
  ResourceSweepReport,
} from '../process/resource-sweep.mts'

export interface ResourceSweepLaneContext {
  readonly deadline: number
  readonly repoRoot: string
  readonly resources: Omit<ResourceSweepOptions, 'repoRoot'>
}

export interface ResourceSweepLaneResult {
  readonly data?: ResourceSweepReport | undefined
  readonly errors: readonly string[]
  readonly lane: 'resources'
  readonly ok: boolean
}

export async function runResourceSweepLane(
  context: ResourceSweepLaneContext,
): Promise<ResourceSweepLaneResult> {
  const data = await runResourceSweep({
    ...context.resources,
    budgetMs: Math.max(1, context.deadline - Date.now()),
    repoRoot: context.repoRoot,
  })
  const errors = [
    ...data.errors,
    ...(data.timedOut ? ['resource sweep budget exhausted'] : []),
  ]
  return { data, errors, lane: 'resources', ok: errors.length === 0 }
}
