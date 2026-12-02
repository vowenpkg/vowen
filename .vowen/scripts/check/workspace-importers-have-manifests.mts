#!/usr/bin/env node
/**
 * @file Asserts every directory pnpm reads as a workspace importer carries a
 *   `package.json`, and sweeps the ones that don't. pnpm treats a directory
 *   holding `node_modules/` as an importer candidate. When such a dir has NO
 *   `package.json`, every `pnpm run <script>` in the repo dies with
 *   `ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND` — lint, format, test, the pre-commit
 *   gate, all of it, until a human finds the stray dir. That happened for real:
 *   a vowen script resolved its runtime cache relative to a
 *   `template/base/universal/**` file instead of the repo root and wrote
 *   `template/base/universal/node_modules/.cache/vowen/`. 280 KB of regenerable
 *   cache in a package-shaped path took the whole toolchain down, and the
 *   failure names only `template/base/universal`, which points nowhere near the
 *   writer. A stray is a `node_modules/` dir whose parent has no manifest and
 *   which is therefore not a real workspace package. It holds only regenerable
 *   artifacts by definition (nothing declares it, so nothing installs into it),
 *   which is why `--fix` can delete it outright. Usage: `node
 *   .vowen/scripts/check/workspace-importers-have-manifests.mts` reports;
 *   `--fix` sweeps them.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { strictDelete } from '../fs/strict.mts'
import { debugNs } from './debug.mts'
import { normalizePath } from './shared/paths.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Directory names never descended while hunting strays: installed trees,
// build output, and VCS metadata.
const SKIP_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.jj',
  'node_modules',
  'target',
])

/**
 * A `node_modules/` dir is STRAY when its parent directory carries no
 * `package.json` — pnpm then sees an importer it cannot resolve. Exported
 * for tests.
 */
export function isStrayImporter(nodeModulesDir: string): boolean {
  return !existsSync(path.join(path.dirname(nodeModulesDir), 'package.json'))
}

/**
 * The static prefix of a workspace glob — everything before its first `*`.
 * `packages/ai/catalog/hooks/vowen/*` →
 * `packages/ai/catalog/hooks/vowen`. Exported for tests.
 */
export function globPrefix(glob: string): string {
  const star = glob.indexOf('*')
  const head = star === -1 ? glob : glob.slice(0, star)
  return normalizePath(head).replace(/\/+$/, '')
}

/**
 * Read the `packages:` globs from a repo's pnpm-workspace.yaml. Best-effort:
 * an unreadable/absent file yields no globs, so the caller flags nothing.
 */
export function workspaceGlobs(root: string): string[] {
  let raw
  try {
    raw = readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')
  } catch {
    return []
  }
  const globs: string[] = []
  let inPackages = false
  const lines = raw.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (/^packages:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (inPackages) {
      const item = /^\s+-\s*['"]?([^'"#]+?)['"]?\s*$/.exec(line)
      if (item) {
        globs.push(item[1]!)
        continue
      }
      if (line.trim() !== '' && !line.startsWith(' ')) {
        break
      }
    }
  }
  return globs
}

/**
 * True when `parentRel` (repo-relative POSIX, the dir holding the stray
 * node_modules) is an ANCESTOR of some workspace-glob path. Only then does
 * pnpm walk into it as an importer candidate and blow up on the missing
 * manifest — a stray anywhere else (docker staging output, a vendored tree)
 * is inert, and flagging it would make the guard cry wolf. Exported for
 * tests.
 */
export function poisonsWorkspace(
  parentRel: string,
  globs: readonly string[],
): boolean {
  const parent = normalizePath(parentRel).replace(/\/+$/, '')
  if (parent === '' || parent === '.') {
    return false
  }
  return globs.some(g => globPrefix(g).startsWith(`${parent}/`))
}

function collectPoisonableAncestors(globs: readonly string[]): string[] {
  const ancestors = new Set<string>()
  for (let i = 0, { length } = globs; i < length; i += 1) {
    const prefix = globPrefix(globs[i]!)
    if (!prefix) {
      continue
    }
    const segments = prefix.split('/').filter(Boolean)
    let current = ''
    for (let j = 0, end = segments.length - 1; j < end; j += 1) {
      const seg = segments[j]!
      if (SKIP_DIRS.has(seg)) {
        break
      }
      current = current ? `${current}/${seg}` : seg
      ancestors.add(current)
    }
  }
  return [...ancestors].toSorted()
}

/**
 * Inspect every workspace-glob ancestor under `root` for stray `node_modules/`
 * dirs, returning repo-relative POSIX paths (sorted). Only strict ancestors of
 * a workspace glob prefix can satisfy `poisonsWorkspace`, so probing those
 * paths directly matches a full-tree walk in O(ancestors) syscalls.
 */
export async function findStrayImporters(root: string): Promise<string[]> {
  const globs = workspaceGlobs(root)
  if (globs.length === 0) {
    return []
  }
  const ancestors = collectPoisonableAncestors(globs)
  const found: string[] = []
  for (let i = 0, { length } = ancestors; i < length; i += 1) {
    const parentRel = ancestors[i]!
    const candidateAbs = path.join(root, parentRel, 'node_modules')
    try {
      if (!statSync(candidateAbs).isDirectory()) {
        continue
      }
    } catch {
      continue
    }
    if (isStrayImporter(candidateAbs)) {
      found.push(`${parentRel}/node_modules`)
    }
  }
  return found
}

export async function main(): Promise<void> {
  const fix = process.argv.includes('--fix')
  const strays = await findStrayImporters(REPO_ROOT)
  if (strays.length === 0) {
    return
  }
  if (fix) {
    for (const rel of strays) {
      // eslint-disable-next-line no-await-in-loop
      await strictDelete(path.join(REPO_ROOT, rel), {
        where: 'check/workspace-importers-have-manifests.mts',
      })
      debugNs('vowen:check', `Swept stray importer: ${rel}`)
    }
    return
  }
  logger.fail(
    `${strays.length} stray node_modules dir(s) poison pnpm workspace ` +
      `resolution.`,
  )
  for (const rel of strays) {
    logger.substep(rel)
  }
  logger.log(
    'Their parent has no package.json, so pnpm reads each as an importer it ' +
      'cannot resolve and EVERY `pnpm run <script>` fails with ' +
      'ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND. Fix: re-run with --fix to sweep ' +
      "them, then anchor the writing script's cache at the REPO ROOT — never " +
      'relative to a payload file.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every directory pnpm reads as a workspace importer carries a package.json',
  help: `Usage: node .vowen/scripts/check/workspace-importers-have-manifests.mts [flags]

  --fix  delete each stray node_modules dir whose parent has no manifest`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
