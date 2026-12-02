#!/usr/bin/env node
/**
 * @file Guard npm `prepublishOnly` so package publishing only runs inside
 *   GitHub Actions CI (`GITHUB_ACTIONS=true`).
 */

import process from 'node:process'

import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

export interface AssertCiResult {
  readonly ok: boolean
  readonly githubActions: boolean
  readonly error?: string | undefined
}

export function checkCiPublishEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AssertCiResult {
  const githubActions = env['GITHUB_ACTIONS'] === 'true'
  return githubActions
    ? { ok: true, githubActions: true }
    : {
        ok: false,
        githubActions: false,
        error: 'Publish through the npm workflow',
      }
}

export function runAssertCiCli(
  args: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const result = checkCiPublishEnv(env)
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
  } else if (!result.ok) {
    console.error(result.error)
  }
  return result.ok ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Assert package publish runs only inside GitHub Actions CI (prepublishOnly guard)',
  help: 'Usage: node scripts/publish/assert-ci.mts [--json]',
  json: 'native',
  intents: [
    'assert ci publish environment',
    'verify github actions publish guard',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runAssertCiCli(process.argv.slice(2)), SCRIPT_META)
}
