#!/usr/bin/env node
/**
 * @file Thin entry shim — real script lives in lockstep/emit-schema.mts. Calls
 *   main() explicitly; a bare `import` silently emitted nothing because the
 *   imported module's isMainModule guard is false when it is not the entry.
 */

import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { main, SCRIPT_META } from './lockstep/emit-schema.mts'

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
