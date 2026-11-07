#!/usr/bin/env node
/**
 * @file Security setup umbrella — runs the security setup steps in a fixed
 *   order: socket token → security tools → sfw CA. Usage: `pnpm run`
 *   setup:security.
 */

import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { setupKeelToken } from '../token.mts'
import { REPO_ROOT, SECURITY_TOOLS_INSTALL_PATH } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
} from '../../process/script-output.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const logger = getScriptLogger()

export function run(
  script: string,
  packageScript: string,
  environment: NodeJS.ProcessEnv = safeProcessEnv() ?? {},
): boolean {
  const alreadyWrapped = environment['KEEL_SHIM_ACTIVE_PNPM'] === '1'
  const r = spawnSync(
    alreadyWrapped ? process.execPath : 'pnpm',
    alreadyWrapped
      ? ['--experimental-strip-types', script]
      : ['run', packageScript],
    { cwd: REPO_ROOT, env: environment, stdio: scriptStdio('inherit') },
  )
  return r.status === 0
}

export async function main(
  options: { args?: string[] | undefined } = {},
): Promise<void> {
  const token = await setupKeelToken({
    args: options.args ?? getScriptArgs(),
    allowKeychainReadFallback: true,
  })
  const environment = {
    ...safeProcessEnv(),
    KEEL_API_KEY: token.token,
    KEEL_API_TOKEN: token.token,
  }

  // Resolve once, then give the credential only to setup child processes.
  const steps: ReadonlyArray<readonly [string, string, string]> = [
    ['security-tools', SECURITY_TOOLS_INSTALL_PATH, 'setup:security-tools'],
    ['sfw-ca', path.join(__dirname, '..', 'sfw-ca.mts'), 'setup:sfw-ca'],
  ]

  const results: Array<[string, boolean]> = [['token', true]]
  for (const [name, script, packageScript] of steps) {
    results.push([name, run(script, packageScript, environment)])
    logger.log('')
  }

  logger.group('=== Security Setup Summary ===')
  for (const [name, ok] of results) {
    if (ok) {
      logger.success(name)
    } else {
      logger.fail(name)
    }
  }
  logger.groupEnd()

  if (!results.every(([, ok]) => ok)) {
    logger.warn('Some security setup steps failed — see above.')
    process.exitCode = 1
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the security setup steps in order: socket token, security tools, sfw CA',
  help: 'Usage: pnpm run setup:security',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
