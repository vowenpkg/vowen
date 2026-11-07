import { getScriptLogger } from '../process/script-output.mts'
import { sharedScriptsKeelFormatMtsPath } from '../paths/util.mts'
/*
 * @file Code-as-law for the new-script contract's test bullet
 *   (docs/vowen/agents.md/self-describing-scripts.md): a NEW repo-owned entry
 *   script is born with a unit test. Scans every `scripts/repo/**` `.mts`
 *   carrying a real top-level entry guard (the same parsed scope test
 *   `entry-scripts-are-self-describing` uses) and flags each one that has no
 *   mirror-named `<name>.test.mts` anywhere under `test/` — unless the
 *   member's `.config/repo/keel.json` grandfathers it under
 *   `bornTested.grandfathered`.
 *
 *   The grandfather list is a RATCHET, script-owned, never hand-edited:
 *   `--update-baseline` rewrites it to exactly the current untested set, so
 *   enrolling a repo is one run, a script that gains a test falls off the
 *   list on the next update, and a brand-new script can never enter it by
 *   hand without showing up in review as a config diff.
 *
 *   Keel-owned scripts (`scripts/vowen/**`) are out of scope here: their
 *   tests live in the keel (`cascaded-keel-trees-have-no-tests`), so
 *   a member cannot and should not carry them.
 *
 *   Run standalone: `node scripts/vowen/check/entry-scripts-are-born-tested.mts`
 *   Enroll / ratchet: `node scripts/vowen/check/entry-scripts-are-born-tested.mts --update-baseline`
 */

import { writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { globSync } from '@fleet/lib-stable/globs/match'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  findKeelConfig,
  loadKeelConfig,
  REPO_ROOT,
} from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { discoverEntryScripts } from '../entry-scripts/discovery.mts'
import type { EntryScript } from '../entry-scripts/discovery.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface Finding {
  // repo-root-relative path of the untested entry script.
  file: string
  // The test filename the mirror-naming convention expects.
  wanted: string
}

/**
 * The grandfathered script list from the member config's `bornTested`
 * section — empty when the config or the section is absent, so a repo with
 * no enrollment holds every entry script to the contract.
 */
export function grandfatheredScripts(repoRoot: string = REPO_ROOT): string[] {
  const config = loadKeelConfig(repoRoot)
  const section = config?.value['bornTested']
  if (typeof section !== 'object' || section === null) {
    return []
  }
  const list = (section as Record<string, unknown>)['grandfathered']
  return Array.isArray(list) ? list.filter(f => typeof f === 'string') : []
}

/**
 * Every repo-owned entry script (top-level entry guard, parsed not
 * regexed) with no mirror-named `<name>.test.mts` under `test/`. Pure over
 * the filesystem snapshot — exported for tests and the baseline writer.
 */
export function scanUntested(
  repoRoot: string = REPO_ROOT,
  entries: readonly EntryScript[] = discoverEntryScripts({ repoRoot }),
): Finding[] {
  const testNames = new Set(
    globSync(['test/**/*.test.mts'], {
      absolute: false,
      cwd: repoRoot,
      // A workspace member's test tree can sit beside hundreds of installed
      // packages — walking them OOMs the scan (keel-lib, 352 projects).
      ignore: ['**/node_modules/**'],
    }).map(f => path.basename(f)),
  )
  const findings: Finding[] = []
  for (const entry of entries) {
    const rel = entry.file
    if (!normalizePath(rel).startsWith('scripts/repo/')) {
      continue
    }
    const stem = path.basename(rel, '.mts')
    const wanted = `${stem}.test.mts`
    // A script under a `check/` directory may also be mirrored as
    // `check-<stem>.test.mts`. That prefix is a blessed variant in
    // `tests-are-mirror-named`, so accepting only the bare stem here made the
    // two checks disagree about the same file: one demanded the prefix, this
    // one reported the correctly-named test as missing.
    const prefixed = `check-${stem}.test.mts`
    const isCheckScript = normalizePath(rel).includes('/check/')
    if (!testNames.has(wanted) && !(isCheckScript && testNames.has(prefixed))) {
      findings.push({ file: rel, wanted })
    }
  }
  return findings
}

/**
 * Rewrite the config's `bornTested.grandfathered` list to exactly the
 * current untested set — the enrollment run and the ratchet are the same
 * operation. Returns the written list, or `undefined` when the member has no
 * `.config/repo/keel.json` to hold it.
 */
export function updateBaseline(
  repoRoot: string = REPO_ROOT,
): string[] | undefined {
  const config = loadKeelConfig(repoRoot)
  if (!config) {
    return undefined
  }
  const grandfathered = scanUntested(repoRoot)
    .map(f => f.file)
    .toSorted()
  const next = { ...config.value, bornTested: { grandfathered } }
  writeFileSync(
    config.location.path,
    stringifyWithFormatting(next, getDefaultFormatting()),
  )
  return grandfathered
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every repo-owned entry script is born with a mirror-named unit test (grandfather list is a script-owned ratchet)',
  help: `Usage: node scripts/vowen/check/entry-scripts-are-born-tested.mts [--update-baseline]

  --update-baseline  rewrite bornTested.grandfathered in .config/repo/keel.json to the current untested set`,
  json: 'result',
}

export function main(
  options: { entries?: readonly EntryScript[] | undefined } = {},
): number {
  if (process.argv.includes('--update-baseline')) {
    const written = updateBaseline()
    const location = findKeelConfig()
    if (written !== undefined && location) {
      // JSON.stringify's reflow is not the repo's JSON style — the formatter
      // owns that, so the write is immediately reformatted rather than
      // leaving churn for a hand-run (code-first-then-ai).
      spawnSync(
        process.execPath,
        [sharedScriptsKeelFormatMtsPath(REPO_ROOT), location.path],
        { cwd: REPO_ROOT, stdio: 'ignore' },
      )
    }
    if (written === undefined) {
      logger.error(
        'entry-scripts-are-born-tested: no .config/repo/keel.json to hold the baseline.\n' +
          '  Where: this repo root.\n' +
          '  Saw:   the member config is absent; wanted the cascaded config file.\n' +
          '  Fix:   run the cascade first, then re-run with --update-baseline.',
      )
      return 1
    }
    logger.log(
      `entry-scripts-are-born-tested: baseline updated — ${written.length} grandfathered script(s).`,
    )
    return 0
  }
  const grandfathered = new Set(grandfatheredScripts())
  const findings = scanUntested(REPO_ROOT, options.entries).filter(
    f => !grandfathered.has(f.file),
  )
  if (findings.length === 0) {
    debugNs(
      'keel:check',
      'every new repo entry script is born with a unit test',
    )
    return 0
  }
  logger.error(
    `entry-scripts-are-born-tested: ${findings.length} entry script(s) have no mirror-named unit test.`,
  )
  logger.error(
    '  A new script is born tested (docs/vowen/agents.md/self-describing-scripts.md); add the test, or ratchet a pre-contract script in via --update-baseline.',
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    logger.error(`  • ${f.file} (wanted test/**/${f.wanted})`)
  }
  return 1
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
