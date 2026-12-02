#!/usr/bin/env node
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { installTypeSafeLoopbackCapability } from './loopback-auth.mts'
import { requestBalancerRefresh } from './refresh/control.mts'
import { serviceOwnsProcess } from './service/index.mts'
import { verifyTypeSafeLocalModels } from './typesafe/client.mts'

export const logger = getScriptLogger()

export interface TypeSafeDoctorDependencies {
  readonly installCapability?:
    | typeof installTypeSafeLoopbackCapability
    | undefined
  readonly refresh?: typeof requestBalancerRefresh | undefined
  readonly verify?: typeof verifyTypeSafeLocalModels | undefined
}

export async function runTypeSafeDoctor(
  config: { readonly fix: boolean },
  dependencies: TypeSafeDoctorDependencies = {},
): Promise<number> {
  const { fix } = config
  const {
    installCapability = installTypeSafeLoopbackCapability,
    refresh = requestBalancerRefresh,
    verify = verifyTypeSafeLocalModels,
  } = dependencies
  if (fix) {
    await installCapability()
    const result = await refresh({ supervised: serviceOwnsProcess })
    if (result.status === 'unavailable') {
      throw new Error(
        'AI balancer repair failed. Where: supervised service. Saw: no active service. Wanted: a refreshed loopback proxy. Fix: run pnpm run ai-balancer:service install.',
      )
    }
  }
  await verify()
  logger.success('ai-balancer doctor: TypeSafe models route is ready.')
  return 0
}

export async function main(): Promise<number> {
  const args = getScriptArgs()
  if (args.some(arg => arg !== '--fix')) {
    throw new Error(
      'Unknown ai-balancer doctor option. Use pnpm run ai-balancer:doctor or pnpm run ai-balancer:doctor --fix.',
    )
  }
  return runTypeSafeDoctor({ fix: args.includes('--fix') })
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies the secured local TypeSafe models route and repairs its loopback capability',
  help: `Usage: pnpm run ai-balancer:doctor [--fix]

Checks the local TypeSafe models route without sending application input.
--fix creates the missing loopback capability and refreshes the supervised balancer.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
