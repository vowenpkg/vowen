#!/usr/bin/env node
import { main as sweepMain } from '../../worktree-sweep.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export async function main(): Promise<number> {
  return sweepMain({ args: getScriptArgs(), land: true })
}

const SCRIPT_META: ScriptMeta = {
  describe: 'preview or land verified worktree changes onto a local branch',
  help: 'Usage: pnpm run worktree:land [--fix] [--candidate path] [--target branch] [--reconcile-retained-file path] [--stale-days N] [--budget-ms N]\nDefault: read-only. Add --fix to land verified work and clean completed worktrees. To remove one reviewed candidate with dirty or ignored content or unmerged history, use pnpm run worktree:discard-reviewed <path>.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
