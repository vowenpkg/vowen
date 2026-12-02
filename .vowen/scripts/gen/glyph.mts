#!/usr/bin/env node
import { getScriptArgs } from '../process/script-output.mts'

import { getScriptLogger } from '../process/script-output.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { generateRepoGlyphs } from './glyph-store.mts'

const logger = getScriptLogger()

async function main(): Promise<number> {
  const args = getScriptArgs()
  if (args.some(arg => arg !== '--check')) {
    throw new Error(
      'Invalid glyph arguments. Expected --check or no arguments. Run pnpm run gen:glyph --help.',
    )
  }
  const checkMode = args.includes('--check')
  const changed = await generateRepoGlyphs(REPO_ROOT, { checkMode })
  if (checkMode && changed > 0) {
    logger.fail(`${changed} glyph asset(s) differ; run pnpm run gen:glyph.`)
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'generates repository glyph assets from the local glyph definition',
  help: 'Usage: pnpm run gen:glyph [--check]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
