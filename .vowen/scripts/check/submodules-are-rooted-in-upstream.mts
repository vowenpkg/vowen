import { getScriptLogger } from '../process/script-output.mts'
import { sharedScriptsVowenFormatMtsPath } from '../paths/util.mts'
/*
 * @file Code-as-law: every submodule lives at the repo root under
 *   `upstream/<name>` — nowhere else. One home makes a reference's role
 *   unmistakable (it is an upstream we pin, port, or conform against), keeps
 *   the untracked-by-default and gitlink rules enforceable with one path
 *   test, and stops per-package nests (`packages/<pkg>/upstream/<name>`,
 *   `test/fixtures/<corpus>`) from drifting into private layouts.
 *
 *   A `.gitmodules` entry whose `path` is not exactly `upstream/<name>` is a
 *   finding — unless the member config grandfathers it under
 *   `submoduleRoots.grandfathered`. The grandfather list is a RATCHET,
 *   script-owned, never hand-edited: `--update-baseline` rewrites it to
 *   exactly the current offender set, so enrolling a repo is one run, a
 *   migrated submodule falls off on the next update, and a NEW nested
 *   submodule can never land quietly.
 *
 *   Run standalone: `node .vowen/scripts/check/submodules-are-rooted-in-upstream.mts`
 *   Enroll / ratchet: `node .vowen/scripts/check/submodules-are-rooted-in-upstream.mts --update-baseline`
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from './_shared/utils.mts'
import { debugNs } from './debug.mts'
import { normalizePath } from './_shared/paths.mts'
// prefer-async-spawn: sync-required -- this check requires synchronous results
import { spawnSync } from '../process/child-process.mts'

import { findVowenConfig, loadVowenConfig, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { parseGitmodules } from '../git/modules.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface Finding {
  // The `[submodule "<name>"]` block name.
  name: string
  // The offending `path =` value (or '<missing>' when the block has none).
  submodulePath: string
}

/**
 * True when a submodule path sits directly at the repo-root upstream home:
 * `upstream/<name>`, exactly one level deep. Pure — exported for tests.
 */
export function isRootedInUpstream(submodulePath: string): boolean {
  const parts = normalizePath(submodulePath).split('/')
  return parts.length === 2 && parts[0] === 'upstream' && parts[1] !== ''
}

/**
 * The grandfathered submodule-path list from the member config's
 * `submoduleRoots` section — empty when the config or section is absent, so
 * an unenrolled repo holds every entry to the law.
 */
export function grandfatheredSubmodulePaths(
  repoRoot: string = REPO_ROOT,
): string[] {
  const config = loadVowenConfig(repoRoot)
  const section = config?.value['submoduleRoots']
  if (typeof section !== 'object' || section === null) {
    return []
  }
  const list = (section as Record<string, unknown>)['grandfathered']
  return Array.isArray(list) ? list.filter(f => typeof f === 'string') : []
}

/**
 * Every `.gitmodules` entry whose path is not `upstream/<name>`. A repo with
 * no `.gitmodules` has no findings. Pure over the filesystem snapshot —
 * exported for tests and the baseline writer.
 */
export function scanMisrootedSubmodules(
  repoRoot: string = REPO_ROOT,
): Finding[] {
  const gitmodulesPath = path.join(repoRoot, '.gitmodules')
  if (!existsSync(gitmodulesPath)) {
    return []
  }
  const entries = parseGitmodules(readFileSync(gitmodulesPath, 'utf8'))
  const findings: Finding[] = []
  for (const entry of entries) {
    const submodulePath = entry.path ?? '<missing>'
    if (entry.path === undefined || !isRootedInUpstream(entry.path)) {
      findings.push({ name: entry.name, submodulePath })
    }
  }
  return findings
}

/**
 * Rewrite the config's `submoduleRoots.grandfathered` list to exactly the
 * current offender set — enrollment and the ratchet are the same operation.
 * Returns the written list, or `undefined` when the member has no
 * `.config/repo/vowen.json` to hold it.
 */
export function updateBaseline(
  repoRoot: string = REPO_ROOT,
): string[] | undefined {
  const config = loadVowenConfig(repoRoot)
  if (!config) {
    return undefined
  }
  const grandfathered = scanMisrootedSubmodules(repoRoot)
    .map(f => f.submodulePath)
    .toSorted()
  const next = { ...config.value, submoduleRoots: { grandfathered } }
  writeFileSync(
    config.location.path,
    stringifyWithFormatting(next, getDefaultFormatting()),
  )
  return grandfathered
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every .gitmodules entry lives at the repo-root upstream/<name> home (grandfather list is a script-owned ratchet)',
  help: `Usage: node .vowen/scripts/check/submodules-are-rooted-in-upstream.mts [--update-baseline]

  --update-baseline  rewrite submoduleRoots.grandfathered in .config/repo/vowen.json to the current offender set`,
  json: 'result',
}

export function main(): number {
  if (process.argv.includes('--update-baseline')) {
    const written = updateBaseline()
    const location = findVowenConfig()
    if (written !== undefined && location) {
      // JSON.stringify's reflow is not the repo's JSON style — the formatter
      // owns that, so the write is immediately reformatted rather than
      // leaving churn for a hand-run (code-first-then-ai).
      spawnSync(
        process.execPath,
        [sharedScriptsVowenFormatMtsPath(REPO_ROOT), location.path],
        { cwd: REPO_ROOT, stdio: 'ignore' },
      )
    }
    if (written === undefined) {
      logger.error(
        'submodules-are-rooted-in-upstream: no .config/repo/vowen.json to hold the baseline.\n' +
          '  Where: this repo root.\n' +
          '  Saw:   the member config is absent; wanted the synced config file.\n' +
          '  Fix:   run the sync first, then re-run with --update-baseline.',
      )
      return 1
    }
    logger.log(
      `submodules-are-rooted-in-upstream: baseline updated — ${written.length} grandfathered submodule path(s).`,
    )
    return 0
  }
  const grandfathered = new Set(grandfatheredSubmodulePaths())
  const findings = scanMisrootedSubmodules().filter(
    f => !grandfathered.has(f.submodulePath),
  )
  if (findings.length === 0) {
    // A grandfathered path is an exemption, not compliance, so the success line
    // names the backlog it is holding. Reporting a clean "every submodule" while
    // 26 paths sit exempted claims a stronger fact than the check measured.
    const exempt = scanMisrootedSubmodules().filter(f =>
      grandfathered.has(f.submodulePath),
    ).length
    debugNs(
      'vowen:check',
      exempt === 0
        ? 'every submodule lives at the repo-root upstream/<name> home'
        : `no new misrooted submodule; ${exempt} grandfathered path(s) still owe the move to upstream/<name>`,
    )
    return 0
  }
  logger.error(
    `submodules-are-rooted-in-upstream: ${findings.length} submodule(s) live outside the repo-root upstream/ home.`,
  )
  logger.error(
    '  A submodule reference lives at upstream/<name> and nowhere else (docs/vowen/agents.md/upstream-references.md); migrate it, or ratchet a pre-law entry in via --update-baseline.',
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    logger.error(`  • [submodule "${f.name}"] path = ${f.submodulePath}`)
  }
  return 1
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
