import {
  CapacitySession,
  configuredCapacityWorkers,
} from '../test/runtime/session.mts'
import type { CoverageCapacitySession } from './lane-budget.mts'
import { measureCoveragePhase } from './phases.mts'

export function createCoverageCapacity(config: {
  root: string
  args: readonly string[]
}): CoverageCapacitySession {
  let args = config.args
  const session = new CapacitySession({
    workers: () => configuredCapacityWorkers({ root: config.root, args }),
  })
  const capacity = {
    async refresh(nextArgs?: readonly string[] | undefined) {
      if (nextArgs) {
        args = nextArgs
      }
      return await session.refresh()
    },
    budget(baseMs: number) {
      return session.budget(baseMs)
    },
  }
  return capacity
}

export function createCoverageBaselineVerifier(
  capacity: CoverageCapacitySession,
  budgetMs: number,
): () => Promise<void> {
  const before = capacity.budget(budgetMs)
  return async () => {
    await capacity.refresh()
    const after = capacity.budget(budgetMs)
    if (
      after.refused ||
      after.multiplier !== 1 ||
      before.reason !== after.reason
    ) {
      throw new Error(
        'Coverage baseline capacity changed. Where: measured runtime. Saw: a changed capacity decision; wanted stable normal capacity. Fix: rerun without changing power or runtime capacity.',
      )
    }
  }
}

export async function measureCapacityCoveragePhase<T>(
  capacity: CoverageCapacitySession | undefined,
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  await capacity?.refresh()
  return await measureCoveragePhase(name, run)
}
