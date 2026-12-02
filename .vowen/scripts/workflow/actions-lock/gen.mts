import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { runActionsLockCommand } from './actions-lock.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'run the pinned GitHub Actions lock generate operation',
  help: 'Usage: pnpm run workflow:actions:lock:generate [--json] [workflow-path ...]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runActionsLockCommand('generate'), SCRIPT_META)
}
