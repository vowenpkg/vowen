#!/usr/bin/env node
import process from 'node:process'

import { runReviewMain } from '../../../../scripts/vowen/ai/review/run.mts'
import { isMainModule } from '../../../../scripts/vowen/process/is-main-module.mts'
import { runMain } from '../../../../scripts/vowen/process/main/run.mts'

import type { ScriptMeta } from '../../../../scripts/vowen/process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'runs the canonical frozen-scope review workflow',
  help: 'Usage: pnpm run review:pr [options]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runReviewMain(process.argv.slice(2)), SCRIPT_META)
}
