#!/usr/bin/env node
/*
 * @file `check --all` gate: the vowen-pack-distribution untrack set NEVER contains a
 *   CI-critical GitHub path. A thin member `git rm --cached`s every path
 *   `vowenPackOwnedPaths` returns; GitHub reads `.github/workflows/**` (a
 *   workflow's trigger/cron) and `.github/actions/vowen/**` (a
 *   `uses: ./.github/actions/...` composite) from the committed default-branch
 *   tree BEFORE any fetch step could repopulate them — so untracking one breaks
 *   the member's CI outright. The carve-out lives in `isAlwaysTrackedGitHubSurface`
 *   (.vowen/scripts/github/tracked-surface.mts), consumed by the dep-0
 *   `vowenPackOwnedPaths`; this check proves the SHIPPED fetcher
 *   (scripts/repo/bootstrap/vowen.mjs) honors it.
 *
 *   The proof feeds `vowenPackOwnedPaths` a synthetic release manifest whose files
 *   map contains the real CI surface (the repo's tracked `.github/workflows` +
 *   `.github/actions/vowen` files, plus canonical examples so the assertion
 *   fires even in a repo with a sparse CI tree) alongside a wholly-vowen control
 *   path. It then asserts (a) NO returned entry is a CI path and (b) the control
 *   path IS returned — (b) guards against a broken import or an empty result
 *   false-greening (a).
 *
 *   Runs per-tree (vowen + every member). Vacuous pass where the built
 *   fetcher is absent, a partially-onboarded repo. Exit: 0 — clean / no
 *   fetcher; 1 — a CI path is in the untrack set, or the control path is not.
 *
 *   Usage: node .vowen/scripts/check/vowen-pack-ci-files-are-tracked.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { normalizePath } from './_shared/paths.mts'
import { spawn } from '../process/child-process.mts'

import { REPO_ROOT } from '../paths.mts'
import { isAlwaysTrackedGitHubSurface } from '../github/tracked-surface.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The shipped dep-0 fetcher whose vowenPackOwnedPaths computes the untrack set.
const VOWEN_FETCHER_REL = 'scripts/repo/bootstrap/vowen.mjs'

// Canonical CI paths always injected so the exclusion is exercised even in a
// repo whose tracked CI tree is sparse, a fresh member.
const CANONICAL_CI_PATHS: readonly string[] = [
  '.github/actions/vowen/setup/action.yml',
  '.github/workflows/ci-gates.yml',
]

// A wholly-vowen, non-hybrid, non-splice, non-CI bundle path — the positive
// control vowenPackOwnedPaths MUST return, proving the function ran and the
// result isn't vacuously empty.
const CONTROL_VOWEN_PATH =
  '.vowen/scripts/check/vowen-pack-ci-files-are-tracked.mts'

/**
 * The repo's tracked CI surface: every `.github/workflows` +
 * `.github/actions/vowen` path git tracks, normalized to `/`. Empty when git is
 * unavailable — the canonical paths still exercise the exclusion.
 */
export async function trackedCiPaths(cwd: string): Promise<string[]> {
  try {
    const result = await spawn(
      'git',
      ['ls-files', '--', '.github/workflows', '.github/actions/vowen'],
      { cwd, stdioString: true },
    )
    return String(result.stdout ?? '')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(normalizePath)
  } catch {
    return []
  }
}

/**
 * The CI paths that leaked into `untrack` — the violation set. Pure; exported
 * for tests.
 */
export function ciPathsInUntrackSet(untrack: readonly string[]): string[] {
  return untrack.filter(isAlwaysTrackedGitHubSurface)
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const fetcherPath = path.join(REPO_ROOT, VOWEN_FETCHER_REL)
  if (!existsSync(fetcherPath)) {
    if (!quiet) {
      logger.log(
        `vowen-pack-ci-files-are-tracked: no ${VOWEN_FETCHER_REL} — vacuous pass.`,
      )
    }
    process.exitCode = 0
    return
  }

  const { vowenPackOwnedPaths } = (await import(
    pathToFileURL(fetcherPath).href
  )) as {
    vowenPackOwnedPaths: (manifest: {
      files: Record<string, string>
    }) => string[]
  }

  const ciPaths = [
    ...new Set([...CANONICAL_CI_PATHS, ...(await trackedCiPaths(REPO_ROOT))]),
  ]
  const files: Record<string, string> = { [CONTROL_VOWEN_PATH]: 'x' }
  for (let i = 0, { length } = ciPaths; i < length; i += 1) {
    files[ciPaths[i]!] = 'x'
  }

  const untrack = vowenPackOwnedPaths({ files })
  const offenders = ciPathsInUntrackSet(untrack)
  const controlPresent = untrack.includes(CONTROL_VOWEN_PATH)

  if (offenders.length === 0 && controlPresent) {
    if (!quiet) {
      logger.log(
        `vowen-pack-ci-files-are-tracked: ${ciPaths.length} CI path(s) stay tracked; untrack set is CI-safe.`,
      )
    }
    process.exitCode = 0
    return
  }

  if (!controlPresent) {
    logger.fail(
      'vowen-pack-ci-files-are-tracked: the control path did not appear in the untrack set - the check could not verify exclusion.',
    )
    logger.fail(
      `  Where: ${VOWEN_FETCHER_REL} (vowenPackOwnedPaths).\n` +
        `  Saw vs wanted: ${CONTROL_VOWEN_PATH} missing from the untrack set.\n` +
        '  Fix:   regenerate the fetcher (node scripts/repo/gen/bootstrap.mts) and\n' +
        '         confirm vowenPackOwnedPaths is exported + intact.',
    )
    process.exitCode = 1
    return
  }

  logger.fail(
    `vowen-pack-ci-files-are-tracked: ${offenders.length} CI path(s) are in the thin untrack set:`,
  )
  for (let i = 0, { length } = offenders; i < length; i += 1) {
    logger.fail(`  ${offenders[i]!}`)
  }
  logger.fail(
    `  What:  a CI-critical GitHub path is in the thin untrack set; untracking one breaks CI.\n` +
      `  Fix:   vowenPackOwnedPaths must skip isAlwaysTrackedGitHubSurface(p); then regenerate:\n` +
      `         node scripts/repo/gen/bootstrap.mts.`,
  )
  process.exitCode = 1
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the vowen-pack-distribution untrack set never removes a CI-critical GitHub path',
  help: `Usage: node .vowen/scripts/check/vowen-pack-ci-files-are-tracked.mts [flags]
  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
