import { errorMessage } from '@fleet/lib-stable/errors/message'

import { snapshotFixWrites } from './ownership.mts'
import { prepareFixStepWrites } from './prepare-writes.mts'
import type { FixContext, FixStep } from './plan.mts'

export async function prepareFixStepExecution(config: {
  readonly context: FixContext
  readonly dirty: ReadonlySet<string>
  readonly errorExitCode: (error: unknown) => number
  readonly execute: (
    context: FixContext,
    step: FixStep,
  ) => Promise<{ exitCode: number; infrastructureFailure: boolean }>
  readonly fail: (message: string) => void
  readonly step: FixStep
}): Promise<{
  readonly before: ReadonlyMap<string, string | undefined>
  readonly step: FixStep
  readonly result: { exitCode: number; infrastructureFailure: boolean }
}> {
  try {
    const step = await prepareFixStepWrites(config.context, config.step)
    return {
      before: snapshotFixWrites(config.context, step, config.dirty),
      result: await config.execute(config.context, step),
      step,
    }
  } catch (error) {
    config.fail(
      `Repair write planning failed. Where: ${config.step.id}. Saw: ${errorMessage(error)}; wanted repository-relative planned writes. Fix: resolve the planning failure and retry.`,
    )
    return {
      before: new Map(),
      result: {
        exitCode: config.errorExitCode(error),
        infrastructureFailure: true,
      },
      step: config.step,
    }
  }
}
