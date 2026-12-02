#!/usr/bin/env node

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { detectPlatform } from './lib/bootstrap-common.mts'
import { installAstGrep } from './lib/install-ast-grep.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export interface SetupAstGrepOptions {
  readonly argv?: readonly string[] | undefined
  readonly detectPlatform?: (() => string) | undefined
  readonly install?: ((platform: string) => string | undefined) | undefined
}

export function setupAstGrep(
  options?: SetupAstGrepOptions | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as SetupAstGrepOptions
  const platform = (opts.detectPlatform ?? detectPlatform)()
  return (opts.install ?? installAstGrep)(platform)
}

export async function main(
  options?: SetupAstGrepOptions | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options } as SetupAstGrepOptions
  const argv = [...(opts.argv ?? getScriptArgs())]
  if (argv.length > 0) {
    getScriptLogger().error(
      'setup:ast-grep: unexpected argument.\n' +
        '  Where: setup argv.\n' +
        '  Saw: an extra argument; wanted none.\n' +
        '  Fix: run node .vowen/scripts/setup/ast-grep.mts.\n',
    )
    return 2
  }
  return setupAstGrep(opts) ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'installs the pinned ast-grep (sg) binary into the vowen rack',
  help: 'Usage: node .vowen/scripts/setup/ast-grep.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
