#!/usr/bin/env node
/**
 * @file Enforce baseline `catalog:` deps ⊆ EXPECTED_CATALOG_ENTRIES ∪
 *   OPTIONAL_CATALOG_ENTRIES. The keel package.json BASELINE
 *   (checks/package-baseline-is-current.mts → CANONICAL_CATALOG_DEPS, derived
 *   from every devDependency the keel pins to `catalog:`) is what the
 *   cascade WRITES onto every member's package.json as `"<name>": "catalog:"`.
 *   For that reference to resolve, the cascade must ALSO inject a matching
 *   `catalog:` entry into the member's pnpm-workspace.yaml — and it only
 *   injects the names in EXPECTED_CATALOG_ENTRIES (always) /
 *   OPTIONAL_CATALOG_ENTRIES, when already present. A baseline dep absent from
 *   BOTH maps gets the package.json `catalog:` ref with NO catalog entry, so
 *   the member's next `pnpm install` dies with
 *   ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC and can never reconcile. Past
 *   incident: the baseline wrote `@types/semver: catalog:` (plus.
 *
 * @types/node, magic-string, markdownlint, markdownlint-cli2, semver, nock)
 *   onto members while none of those were in EXPECTED/OPTIONAL_CATALOG_ENTRIES
 *   — every member cascade (hit on keel-mcp + keel-registry) installed red.
 *   nock was the subtler shape: it WAS in KEEL_CANONICAL_CATALOG_NAMES but
 *   missing from the version-source template/base/universal/.config/vowen/pnpm-workspace.vowen.yaml, so
 *   loadExpectedCatalogEntries() silently skipped it and EXPECTED never carried
 *   it. This gate catches BOTH (a name not in the map, and a name in the map
 *   the version-source drops) because it asserts membership of the RESOLVED
 *   entries, not the raw NAME maps.
 *
 *   The invariant: **EXPECTED_CATALOG_ENTRIES ∪ OPTIONAL_CATALOG_ENTRIES must be
 *   a SUPERSET of the baseline `catalog:` refs** so every `catalog:` the cascade
 *   writes onto a member resolves to a catalog entry the cascade also writes.
 *
 *   Exit 0 = covered. Exit 1 = a baseline dep is uncovered; lists the gaps. CI
 *   gate via scripts/vowen/check.mts. Keel-only — keel repos don't ship
 *   the commit-cascade manifest; the check no-ops there (the cascade hands
 *   members the resolved catalog, not these maps).
 *
 *   Usage: node scripts/vowen/check/baseline-catalog-deps-are-covered.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The keel-only orchestration modules. Keel repos don't ship
// `scripts/repo/commit-cascade/`, so this check is meaningful only when
// invoked from the keel itself (the existsSync gate below makes it a
// no-op everywhere else, keeping the canonical check.mts step inert keel-wide).
const CATALOG_MANIFEST = path.join(
  REPO_ROOT,
  'scripts/repo/commit-cascade/manifest/catalog.mts',
)
const BASELINE_CHECK = path.join(
  REPO_ROOT,
  'scripts/repo/commit-cascade/checks/package-baseline-is-current.mts',
)

/**
 * Compute the coverage gap: baseline `catalog:` deps that are NOT keys of the
 * resolved EXPECTED ∪ OPTIONAL catalog-entry maps. Pure + sorted for stable
 * output + offline-testable.
 */
export function uncoveredBaselineDeps(
  baselineDeps: readonly string[],
  expectedNames: readonly string[],
  optionalNames: readonly string[],
): string[] {
  const covered = new Set<string>([...expectedNames, ...optionalNames])
  const gaps: string[] = []
  for (let i = 0, { length } = baselineDeps; i < length; i += 1) {
    const dep = baselineDeps[i]!
    if (!covered.has(dep)) {
      gaps.push(dep)
    }
  }
  return gaps.toSorted()
}

export async function main(): Promise<void> {
  // Keel-only. Both modules live under scripts/repo/commit-cascade/,
  // which keel repos don't carry — no-op there so the shared check.mts step is
  // inert across the cascaded keel.
  if (!existsSync(CATALOG_MANIFEST) || !existsSync(BASELINE_CHECK)) {
    return
  }
  const quiet = process.argv.includes('--quiet')

  // Dynamic import keeps keel repos, no manifest, from failing at
  // module-resolution time — the existsSync gate above proves they're loadable.
  const { EXPECTED_CATALOG_ENTRIES, OPTIONAL_CATALOG_ENTRIES } = (await import(
    CATALOG_MANIFEST
  )) as {
    EXPECTED_CATALOG_ENTRIES: Readonly<Record<string, unknown>>
    OPTIONAL_CATALOG_ENTRIES: Readonly<Record<string, unknown>>
  }
  const { CANONICAL_CATALOG_DEPS } = (await import(BASELINE_CHECK)) as {
    CANONICAL_CATALOG_DEPS: readonly string[]
  }

  const gaps = uncoveredBaselineDeps(
    CANONICAL_CATALOG_DEPS,
    Object.keys(EXPECTED_CATALOG_ENTRIES),
    Object.keys(OPTIONAL_CATALOG_ENTRIES),
  )

  if (gaps.length === 0) {
    if (!quiet) {
      logger.log(
        `[baseline-catalog-deps-are-covered] all clean — ${CANONICAL_CATALOG_DEPS.length} baseline \`catalog:\` deps all covered.`,
      )
    }
    return
  }

  logger.fail(
    [
      '[baseline-catalog-deps-are-covered] Baseline `catalog:` dep(s) without a matching catalog entry:',
      ...gaps.map(g => `    - ${g}`),
      '  Saw vs wanted: `"<name>": "catalog:"` on a member package.json, no catalog entry.',
      '  Fix: add each name to KEEL_CANONICAL_CATALOG_NAMES (or OPTIONAL_CATALOG_NAMES) in',
      '  scripts/repo/commit-cascade/manifest/catalog.mts and pin its version in',
      '  template/base/universal/.config/vowen/pnpm-workspace.vowen.yaml.',
    ].join('\n'),
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that every baseline catalog: dep is covered by an expected or optional catalog entry',
  help: `Usage: node scripts/vowen/check/baseline-catalog-deps-are-covered.mts [--quiet]

  --quiet  suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
