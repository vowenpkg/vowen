/**
 * @file Unified Rolldown bundle entry for `@vowen/check/laws`:
 *   re-exports the full checker API and executes the unified CLI when invoked
 *   directly (`node
 *   packages/check/codify/dist/codify.generated.mjs`).
 */

export * from './index.mts'

import { runCodeIsLawCliAsync } from './check.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { runScopedChecksCli } from './scoped-runner.mts'

const meta: ScriptMeta = {
  describe:
    'Bundled code-is-law unified gate (single-file Rolldown ESM bundle)',
  help: 'Usage: node codify.generated.mjs [--staged|--changed-only] [--fix] [--sarif] [--json] [--mine-laws]',
  json: 'native',
}

async function runBundleEntryCliAsync(
  args: readonly string[],
): Promise<number> {
  const isScopedMode =
    (args.includes('--staged') || args.includes('--changed-only')) &&
    !args.includes('--fix') &&
    !args.includes('--sarif') &&
    !args.includes('--mine-laws') &&
    !args.some(arg => arg === '--section' || arg.startsWith('--section=')) &&
    !args.includes('--all')
  if (isScopedMode) {
    return runScopedChecksCli(args)
  }
  return await runCodeIsLawCliAsync(args)
}

if (isMainModule(import.meta.url, process.argv[1], true)) {
  runMain(runBundleEntryCliAsync, meta)
}
