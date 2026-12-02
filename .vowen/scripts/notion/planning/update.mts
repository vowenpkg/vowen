#!/usr/bin/env node

import { isMainModule } from '../../process/is-main-module.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { main } from '../status/update.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'formats a planning status update for Notion',
  help: 'Usage: pnpm run notion:planning:update --input <file.json> [--format markdown|notion|update-json] [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs(), 'planning'), SCRIPT_META)
}
