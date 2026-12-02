#!/usr/bin/env node

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { detectPlatform } from './lib/bootstrap-common.mts'
import { installPgbot } from './lib/install-pgbot.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export interface SetupPgbotOptions {
  readonly argv?: readonly string[] | undefined
  readonly detectPlatform?: (() => string) | undefined
  readonly install?: ((platform: string) => string | undefined) | undefined
}

export function setupPgbot(
  options?: SetupPgbotOptions | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as SetupPgbotOptions
  const platform = (opts.detectPlatform ?? detectPlatform)()
  return (opts.install ?? installPgbot)(platform)
}

export async function main(
  options?: SetupPgbotOptions | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options } as SetupPgbotOptions
  const argv = [...(opts.argv ?? getScriptArgs())]
  if (argv.length > 0) {
    getScriptLogger().error(
      'setup:pgbot: unexpected argument.\n' +
        '  Where: setup argv.\n' +
        '  Saw: an extra argument; wanted none.\n' +
        '  Fix: run pnpm run setup:pgbot.\n',
    )
    return 2
  }
  return setupPgbot(opts) ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'installs the opt-in pgbot binary into the vowen rack',
  help: 'Usage: pnpm run setup:pgbot',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
