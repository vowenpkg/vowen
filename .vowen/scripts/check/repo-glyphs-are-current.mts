#!/usr/bin/env node

import { getScriptLogger } from '../process/script-output.mts'
import { generateRepoGlyphs } from '../gen/glyph-store.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export async function checkRepoGlyphs(checkout: string): Promise<number> {
  return generateRepoGlyphs(checkout, { checkMode: true })
}

async function main(): Promise<number> {
  const drift = await checkRepoGlyphs(REPO_ROOT)
  if (drift) {
    logger.fail(
      `${drift} repo glyph assets differ from scripts/repo/gen/glyph.mts. Run pnpm run gen:glyph.`,
    )
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that repo-owned glyph definitions reproduce committed assets',
  help: 'Usage: node .vowen/scripts/check/repo-glyphs-are-current.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
