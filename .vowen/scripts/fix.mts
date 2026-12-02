import process from 'node:process'

import { runFix } from './fix/run.mts'
import { isMainModule } from './process/is-main-module.mts'
import { installChildTeardown } from './process/lifecycle.mts'
import { runMain } from './process/main/run.mts'
import { getScriptArgs } from './process/script-output.mts'
import type { ScriptMeta } from './process/main/run.mts'
import type { ScriptResult } from './process/script-result.mts'

export { shouldSkipCleanScope } from './fix/plan.mts'

export const FIX_USAGE = `Usage: pnpm run fix [--all | --staged | --modified] [--js | --repo] [--no-ai] [<file> ...]

Defaults to modified files. Explicit paths limit repairs to those files.
--all selects all owned source. --repo selects repository repairs.
Use pnpm run ci:fix for CI diagnostics and repair.
Run pnpm install --frozen-lockfile before repairs.
Repairs hold one repository lock and verify the final source once.`

export async function main(
  argv: string[] = getScriptArgs(),
): Promise<ScriptResult> {
  if (argv.includes('--ci')) {
    throw new Error(
      'Fix blocked. Where: command selection. Saw: --ci on pnpm run fix; wanted pnpm run ci:fix. Fix: use pnpm run ci:fix with its supported options.',
    )
  }
  const receipt = await runFix('fix', argv)
  process.exitCode = receipt.exitCode
  return { exitCode: receipt.exitCode, data: receipt }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'repairs scoped source through shared vowen and repository phases, then verifies the result',
  help: FIX_USAGE,
  json: 'result',
  intents: [
    'repair scoped source files',
    'run vowen auto repair',
  ],
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
