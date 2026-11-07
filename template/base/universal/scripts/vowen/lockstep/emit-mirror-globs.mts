#!/usr/bin/env node
/**
 * @file Regenerate the `lockstep-mirrors` block in
 *   `.config/vowen/.prettierignore` from the lockstep manifest. A verbatim
 *   upstream mirror (`file-fork` row with `mirror: true`) is kept
 *   byte-identical with its upstream source, so oxfmt must skip it — but a
 *   blanket ignore of the whole `conformance/shims` dir would also skip the
 *   non-verbatim adapter shims that SHOULD be formatted. This deriver emits the
 *   EXACT declared mirror paths, each `**`-anchored, into a fenced,
 *   machine-owned block; `check/lockstep-mirror-markers-are-declared.mts`
 *   asserts the block matches, so the format-skip set stays manifest-tied. Run
 *   via `pnpm run lockstep:emit-mirror-globs`. Idempotent. Usage: node
 *   scripts/vowen/lockstep/emit-mirror-globs.mts.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { getScriptLogger } from '../process/script-output.mts'

import { resolveManifestRoot } from './manifest.mts'
import {
  collectDeclaredMirrors,
  derivedMirrorGlobs,
  spliceMirrorBlock,
} from './mirror-globs.mts'
import { CONFIG_KEEL_DIR, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const PRETTIERIGNORE_PATH = path.join(CONFIG_KEEL_DIR, '.prettierignore')

export function main(): void {
  if (!existsSync(PRETTIERIGNORE_PATH)) {
    // No keel .prettierignore, a non-keel repo — nothing to emit.
    return
  }
  const mirrors = collectDeclaredMirrors(resolveManifestRoot(REPO_ROOT))
  const globs = derivedMirrorGlobs(mirrors)
  const before = readFileSync(PRETTIERIGNORE_PATH, 'utf8')
  const after = spliceMirrorBlock(before, globs)
  if (after !== before) {
    writeThroughMirrorLock(PRETTIERIGNORE_PATH, after)
    logger.success(
      `wrote ${globs.length} lockstep-mirror glob${globs.length === 1 ? '' : 's'} to ${path.relative(REPO_ROOT, PRETTIERIGNORE_PATH)}`,
    )
    return
  }
  logger.log(
    `${path.relative(REPO_ROOT, PRETTIERIGNORE_PATH)} lockstep-mirrors block already current (${globs.length} entr${globs.length === 1 ? 'y' : 'ies'}).`,
  )
}

// Shared with the lockstep-emit-mirror-globs.mts entry shim.
export const SCRIPT_META: ScriptMeta = {
  describe:
    'regenerates the lockstep-mirrors block in .config/vowen/.prettierignore from the manifest',
  help: 'Usage: pnpm run lockstep:emit-mirror-globs',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
