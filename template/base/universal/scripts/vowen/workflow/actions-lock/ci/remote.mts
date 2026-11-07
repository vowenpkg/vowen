import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import { verifyActionsLockCommand } from '../verification.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'verifies actions.lock against GitHub',
  help: 'Usage: pnpm run workflow:actions:lock:ci:remote [--json] [workflow-path ...]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => verifyActionsLockCommand('ci:remote'), SCRIPT_META)
}
