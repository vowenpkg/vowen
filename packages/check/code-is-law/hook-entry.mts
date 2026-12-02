/**
 * @file Ultra-lightweight Rolldown bundle entry for PreToolUse shell/write
 *   hooks (`_dist/code-is-law-hook.generated.mjs`): bundles only
 *   `check-shell-hook.mts` + its direct policy/catalog helpers (~25 KB vs 713 KB).
 */

export {
  evaluateFileWrite,
  evaluateHookRequest,
  evaluateShellCommand,
  extractCommandFromHookPayload,
  loadCachedCatalog,
  parseHookPayload,
  runHookCli,
} from './check-shell-hook.mts'

import { runHookCli } from './check-shell-hook.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

const meta: ScriptMeta = {
  describe:
    'Bundled lightweight PreToolUse hook enforcing code-is-law on shell commands and script-output writes',
  help: 'Usage: node code-is-law-hook.generated.mjs [--command "<cmd>"|--path "<file>"] [--format agy] [--warn-only] [--json]',
}

if (isMainModule(import.meta.url, process.argv[1], true)) {
  runMain(runHookCli, meta)
}
