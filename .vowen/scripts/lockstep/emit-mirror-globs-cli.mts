#!/usr/bin/env node
/**
 * @file Thin entry shim — real script lives in lockstep/emit-mirror-globs.mts.
 *   Calls main() explicitly; a bare `import` emits nothing because the imported
 *   module's isMainModule guard is false when it is not the entry.
 */

import { main } from './emit-mirror-globs.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe:
    'regenerates the lockstep-mirrors block in .config/.prettierignore from the manifest',
  help: 'Usage: pnpm run lockstep:emit-mirror-globs',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
