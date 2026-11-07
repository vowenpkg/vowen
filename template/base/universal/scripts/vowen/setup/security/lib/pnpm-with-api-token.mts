/**
 * @file Run pnpm as a Sockeye-authorized child with the Keel API credential.
 *   Use this helper when the pnpm shim needs a token before a setup script can
 *   start.
 */

import process from 'node:process'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { findApiToken } from './api-token.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'

export interface PnpmWithApiTokenDependencies {
  readonly findToken: () => Promise<{ token: string | undefined }>
  readonly launch: (
    command: string,
    args: string[],
    options: {
      env: NodeJS.ProcessEnv
      shell: boolean
      stdio: 'inherit'
    },
  ) => { status: number | null }
}

export async function main(
  options: {
    args?: readonly string[] | undefined
    dependencies?: PnpmWithApiTokenDependencies | undefined
  } = {},
): Promise<ScriptResult> {
  const dependencies = options.dependencies ?? {
    findToken: findApiToken,
    launch: spawnSync,
  }
  const token = (await dependencies.findToken()).token
  if (!token) {
    throw new Error(
      'Credential resolution failed. Where: pnpm-with-api-token. Saw no Keel API token in the environment, Keychain, or 1Password. Fix: run pnpm run credentials:sync-token.',
    )
  }
  const result = dependencies.launch(
    'pnpm',
    [...(options.args ?? process.argv.slice(2))],
    {
      env: {
        ...safeProcessEnv(),
        KEEL_API_TOKEN: token,
        KEEL_API_KEY: token,
      },
      shell: isWin32(),
      stdio: 'inherit',
    },
  )
  return { exitCode: result.status ?? 1 }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'runs pnpm with the Keel API token in its child environment',
  help: 'Usage: node scripts/vowen/setup/security/lib/pnpm-with-api-token.mts [pnpm args]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
