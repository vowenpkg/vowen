/**
 * @file Unified Rolldown bundle entry for `@vowen/check/code-is-law`:
 *   re-exports the full checker API and executes the unified CLI when invoked
 *   directly (`node packages/check/code-is-law/_dist/code-is-law.generated.mjs`).
 */

export * from './index.mts'

import { runCodeIsLawCliAsync } from './check.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

const meta: ScriptMeta = {
  describe:
    'Bundled code-is-law unified gate (single-file Rolldown ESM bundle)',
  help: 'Usage: node code-is-law.generated.mjs [--staged|--changed-only] [--fix] [--sarif] [--json] [--mine-laws]',
}

if (isMainModule(import.meta.url, process.argv[1], true)) {
  runMain(runCodeIsLawCliAsync, meta)
}
