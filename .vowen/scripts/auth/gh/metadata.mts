#!/usr/bin/env node
/**
 * @file Gh metadata: prints { source, length } from the gh-token slot. The
 *   token is NEVER printed. See docs/vowen/agents.md/gh-token-hygiene.md.
 */

import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { resolveGhToken } from './token-library.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'print gh-token slot metadata: { source, length } only',
  help: 'Usage: node gh/metadata.mts\nPrints { source, length } for the resolved gh token. Never the token.',
  json: 'result',
}

async function main(): Promise<void> {
  const resolution = await resolveGhToken()
  getScriptLogger().log(
    JSON.stringify({
      source: resolution?.source ?? undefined,
      length: resolution?.token.length ?? 0,
    }),
  )
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
