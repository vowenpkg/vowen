#!/usr/bin/env node
import { detectPlatform } from './lib/bootstrap-common.mts'
import { installFff } from './lib/install-fff.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function setupFff() {
  const binary = installFff(detectPlatform())
  return { __proto__: null, exitCode: binary ? 0 : 1, data: { binary } }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'installs the pinned FFF search server and managed launcher',
  help: 'Usage: pnpm run setup:fff [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(setupFff, SCRIPT_META)
}
