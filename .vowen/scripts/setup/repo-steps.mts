#!/usr/bin/env node
/**
 * @file Run the repo-owned setup steps discovered in `scripts/repo/setup/`.
 *   This is the `setup-all` arm of `discoverRepoSetup`: the full wizard
 *   (`.vowen/scripts/setup/index.mts`) runs the same discovery after its vowen
 *   steps, but `pnpm setup-all` (the lighter chain) does NOT run the wizard —
 *   so without this step the repo-owned steps (pbcopy-handler,
 *   user-global-hooks, user-global-settings) would be silently absent from
 *   `setup-all`. Each step is spawned with `stdio: 'inherit'` so a step's own
 *   failures and operator prompts surface; this runner itself is silent on
 *   success and logs one line per failing step. Steps run in sorted order
 *   (see `discoverRepoSetup`). Usage: node .vowen/scripts/setup/repo-steps.mts.
 */

import { scriptStdio } from '../process/script-output.mts'
import path from 'node:path'

import { getScriptLogger } from '../process/script-output.mts'

// prefer-async-spawn: sync-required -- repo setup steps run synchronously
import { spawnSync } from 'node:child_process'

import { discoverRepoSetup } from '../member/repo-setup.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function main(): number {
  const steps = discoverRepoSetup(REPO_ROOT)
  if (steps.length === 0) {
    return 0
  }
  let exitCode = 0
  for (let i = 0, { length } = steps; i < length; i += 1) {
    const rel = steps[i]!
    const r = spawnSync(
      process.execPath,
      ['--experimental-strip-types', path.join(REPO_ROOT, rel)],
      { cwd: REPO_ROOT, stdio: scriptStdio('inherit') },
    )
    if (r.status !== 0) {
      // One line per failure — the step's own output (inherited stdout/stderr)
      // already carries the detail.
      logger.fail(
        `[setup:repo-steps] ${path.basename(rel)} exited ${r.status ?? 'signal'}.`,
      )
      exitCode = 1
    }
  }
  return exitCode
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'run the repo-owned setup steps in scripts/repo/setup/ (the setup-all arm of discoverRepoSetup)',
  help: 'Usage: node .vowen/scripts/setup/repo-steps.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
