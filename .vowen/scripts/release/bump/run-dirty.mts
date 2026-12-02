#!/usr/bin/env node
/**
 * @file Dedicated bump entry that allows unrelated dirty tracked files while
 *   still refusing dirty manifests, lockfiles, or changelog files that the
 *   release reads or writes. Replaces adding a `--dirty` flag to `run.mts`.
 */

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import { DIRTY_TREE_POLICIES } from './dirty-tree.mts'
import { main as runBump } from './run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'

export const BUMP_DIRTY_USAGE = `Usage: node .vowen/scripts/release/bump/run-dirty.mts [options]

  Runs the release bump while allowing unrelated dirty tracked files to stay
  out of the bump commit. Still refuses when any file the release reads or
  writes (manifests, lockfiles, CHANGELOG.md, workspace files) has uncommitted
  changes.

  Accepts the same release options as .vowen/scripts/release/bump/run.mts.`

export async function main(): Promise<ScriptResult | undefined> {
  return await runBump({
    dirtyTreePolicy: DIRTY_TREE_POLICIES.ALLOW_UNRELATED_DIRTY,
  })
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'bump release version and changelog while allowing unrelated dirty tracked files to stay uncommitted',
  help: BUMP_DIRTY_USAGE,
  intents: ['bump release version with dirty tree'],
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
