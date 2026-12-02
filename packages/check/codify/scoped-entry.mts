/**
 * @file Lightweight Rolldown bundle entry for fast pre-commit / CI scoped
 *   execution (`dist/codify-scoped.generated.mjs`): bundles ONLY
 *   `scoped-runner.mts` + its ~19 check modules (~100 KB vs 692 KB full gate).
 */

export {
  SCOPED_CHECKS,
  discoverChangedFiles,
  runScopedChecks,
  runScopedChecksCli,
  selectScopedChecks,
} from './scoped-runner.mts'

import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { runScopedChecksCli } from './scoped-runner.mts'

const meta: ScriptMeta = {
  describe:
    'Bundled lightweight code-is-law scoped gate (--staged / --changed-only / --files)',
  help: 'Usage: node codify-scoped.generated.mjs [--staged] [--files a,b] [--group <g>] [--list-checks] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url, process.argv[1], true)) {
  runMain(runScopedChecksCli, meta)
}
