#!/usr/bin/env node
import process from 'node:process'

import { runReviewMain } from '../../../../../../.vowen/scripts/ai/review/run.mts'
import { isMainModule } from '../../../../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../../../../.vowen/scripts/process/main/run.mts'

import type { ScriptMeta } from '../../../../../../.vowen/scripts/process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'runs the canonical frozen-scope review workflow',
  help: 'Usage: pnpm run review:pr [options]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runReviewMain(process.argv.slice(2)), SCRIPT_META)
}
