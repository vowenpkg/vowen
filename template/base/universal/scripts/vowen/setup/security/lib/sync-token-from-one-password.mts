/**
 * @file Refresh the Keel API credential from 1Password into Keychain.
 */

import { setupKeelToken } from '../../token.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'

export async function main(): Promise<ScriptResult> {
  const result = await setupKeelToken({ args: ['--refresh'] })
  return { exitCode: 0, data: { source: result.source } }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'refreshes the Keel API token from 1Password into Keychain',
  help: 'Usage: pnpm run credentials:sync-token',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
