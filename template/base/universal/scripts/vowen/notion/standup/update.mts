#!/usr/bin/env node

import { isMainModule } from '../../process/is-main-module.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import { main } from '../status/update.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'formats work items for a Notion standup update',
  help: 'Usage: pnpm run notion:standup:update --input <file.json> [--format markdown|notion]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs(), 'standup'), SCRIPT_META)
}
