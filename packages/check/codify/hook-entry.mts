/**
 * @file Ultra-lightweight Rolldown bundle entry for PreToolUse shell/write
 *   hooks (`dist/codify-hook.generated.mjs`): bundles only
 *   `check-shell-hook.mts` + its direct policy/catalog helpers (~25 KB vs 713
 *   KB).
 */

export {
  evaluateFileWrite,
  evaluateHookRequest,
  evaluateShellCommand,
  extractCommandFromHookPayload,
  formatBlockReason,
  formatHarnessResponse,
  loadCachedCatalog,
  parseHookPayload,
  renderAgentHooksConfig,
  resolveOutputProtocol,
  runHookCli,
} from './check-shell-hook.mts'

import { runHookCli } from './check-shell-hook.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

const meta: ScriptMeta = {
  describe:
    'Agent-agnostic bundled PreToolUse hook enforcing code-is-law on shell commands, script outputs, and timeless docs',
  help: 'Usage: node codify-hook.generated.mjs [--command "<cmd>"|--path "<file>"] [--format auto|agents|claude|codex|cursor] [--warn-only] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url, process.argv[1], true)) {
  runMain(runHookCli, meta)
}
