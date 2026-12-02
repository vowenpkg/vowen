import {
  parseResourceSweepArgs,
  runResourceSweep,
} from '../process/resource-sweep.mts'

import type { ScriptResult } from '../process/script-result.mts'

export interface DoctorResourceProbeConfig {
  readonly args: readonly string[]
  readonly repoRoot: string
}

export async function runDoctorResourceProbes(
  config: DoctorResourceProbeConfig,
): Promise<ScriptResult> {
  const opts = { __proto__: null, ...config } as typeof config
  const parsed = parseResourceSweepArgs(opts.args)
  const resources = await runResourceSweep({
    ...parsed,
    repoRoot: opts.repoRoot,
  })
  return {
    data: { resources },
    exitCode: resources.timedOut || resources.errors.length > 0 ? 1 : 0,
  }
}
