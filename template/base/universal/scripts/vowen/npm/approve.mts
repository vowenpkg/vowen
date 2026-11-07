import { isMainModule } from '../process/is-main-module.mts'
import { runNpmApprove } from './util.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'approves npm staging after exact-byte verification',
  help: `Usage: pnpm run npm:approve [--source-sha <sha> --publish-run-id <id>]

  --dry-run preview approval without mutations
  --source-sha <sha> bind the approval to the signed release source
  --publish-run-id <id> bind the approval to the successful publish run`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(runNpmApprove, SCRIPT_META)
}
