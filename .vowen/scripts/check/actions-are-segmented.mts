#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedGithubActionsPath } from '../paths/util.mts'
/*
 * @file Vowen-wide check: `.github/actions/` is segmented into `vowen/`
 *   sync-owned, delete-and-replace mirrored, and `repo/` (host-owned) —
 *   the same vowen/repo split as `.claude/hooks/` and
 *   `.config/oxlint-plugin/`. A flat `.github/actions/<name>` entry is a
 *   segmentation violation: the sync's tombstones prune the historical flat
 *   locations, so a new flat action would sit outside both ownership tiers
 *   never synced, yet not declared repo-owned, and a stray file there is
 *   never a valid composite action. CLAUDE.md "hook-registry" (one segmentation
 *   scheme across surfaces).
 *
 *   Exit codes:
 *   - 0 — `.github/actions/` absent, or every visible entry is vowen/ or repo/
 *   - 1 — at least one unsegmented entry found
 *
 *   Usage: node .vowen/scripts/check/actions-are-segmented.mts [--quiet]
 */

import { existsSync, readdirSync } from 'node:fs'
import process from 'node:process'

import { debugNs } from './debug.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const SEGMENT_DIRS = new Set(['vowen', 'repo'])

/**
 * Return the unsegmented entries under an `.github/actions/` directory: every
 * visible entry that is not the `vowen/` or `repo/` segment dir. Dotfiles
 * (.gitkeep, .DS_Store) are skipped — segmentation governs actions, not
 * markers. A missing directory returns [], repos without local actions pass.
 */
export function findUnsegmentedEntries(actionsDir: string): string[] {
  if (!existsSync(actionsDir)) {
    return []
  }
  const violations: string[] = []
  const entries = readdirSync(actionsDir, { withFileTypes: true })
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (entry.name.startsWith('.')) {
      continue
    }
    if (entry.isDirectory() && SEGMENT_DIRS.has(entry.name)) {
      continue
    }
    violations.push(entry.name)
  }
  return violations.toSorted()
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const actionsDir = sharedGithubActionsPath(REPO_ROOT)
  const violations = findUnsegmentedEntries(actionsDir)
  if (violations.length === 0) {
    if (!quiet) {
      debugNs(
        'vowen:check',
        '.github/actions/ is segmented into vowen/ + repo/.',
      )
    }
    return
  }
  logger.fail(
    `.github/actions/ has ${violations.length} unsegmented entr${violations.length === 1 ? 'y' : 'ies'}: ${violations.join(', ')}.`,
  )
  logger.error(
    '  Every local action lives under .github/actions/vowen/ (sync-owned) ' +
      'or .github/actions/repo/ (host-owned) — a flat entry sits outside both ' +
      'ownership tiers.',
  )
  logger.error(
    '  Fix: move a repo-owned action to .github/actions/repo/<name>/ (and ' +
      'repoint its uses: refs); a vowen action is authored in ' +
      'vowen template/base/universal/.github/actions/vowen/ and synced.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that .github/actions/ is segmented into vowen/ and repo/ tiers',
  help: `Usage: node .vowen/scripts/check/actions-are-segmented.mts [--quiet]

  --quiet  suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
