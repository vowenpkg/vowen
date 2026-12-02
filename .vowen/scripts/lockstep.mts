#!/usr/bin/env node
/**
 * @file Thin entry shim — real CLI lives in lockstep/cli.mts. Calls main()
 *   explicitly (cli.mts no longer self-executes on import, so importing its
 *   exports for tests is side-effect-free).
 */

import { main, SCRIPT_META } from './lockstep/cli.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

export const scriptMeta = {
  describe:
    'validates every lockstep.json row against its upstream or sibling ports',
  help: 'Usage: node .vowen/scripts/lockstep.mts [--id <id>] [--plan] [--verify] [--offline] [--json]',
  json: true,
  intents: [
    'sync lockstep templates',
    'sync lockstep',
    'update lockstep templates',
  ],
  replaces: ['cp -r lockstep templates', 'manual lockstep sync'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
