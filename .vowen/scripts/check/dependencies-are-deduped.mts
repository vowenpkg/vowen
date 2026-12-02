#!/usr/bin/env node
import { writeScriptStderr } from '../process/script-output.mts'
import { sharedConfigVowenPath, sharedConfigRepoPath } from '../paths/util.mts'
/*
 * @file Commit-time dedup gate — the code-as-law surface the
 *   `deduping-dependencies` skill cites. Reads `pnpm-lock.yaml` through the
 *   shared `_shared/pnpm-lockfile.mts` graph reader and reports two avoidable
 *   shapes the dedup decision tree is meant to eliminate:
 *
 *   1. CROSS-MAJOR DUPLICATES — a package resolved at more than one distinct
 *      major version in the install tree. Each extra major is dead weight
 *      more bytes, more attack surface, bigger bundles. The skill's decision
 *      tree classifies whether a given family is collapsible; this gate just
 *      surfaces the family so it can't silently re-accumulate.
 *   2. UN-REDIRECTED DROP-INS — a package that has a known
 *      `@vowen-registry/<name>` hardened drop-in yet still resolves from npm
 *      under its own bare name. The drop-in universe is learned from the
 *      RESOLVED world: every `@vowen-registry/*` name the lockfile mentions
 *      override values, resolved package keys, importer specifiers, plus the
 *      synced vowen catalog (`.config/pnpm-workspace.vowen.yaml`).
 *      pnpm rewrites every matching resolution when a redirect override is
 *      present, so a surviving bare package key IS a missing redirect — ranged
 *      overrides that let an old major escape included. A `@vowen-registry/*`
 *      drop-in is vowen-published + audited + API-transparent and
 *      soak-exempt, so an un-redirected copy is a free hardening + dedup win
 *      left on the table.
 *
 *   The judgment (which collapse is safe — format-flip vs API break, the
 *   consumer-grep) stays in the skill; this is the mechanical scan only.
 *
 *   Cross-major enforcement is AUTO-GATED on rolldown — not a config opt-in and
 *   no "reviewed" escape list: a repo that bundles with rolldown pays real bytes
 *   for every duplicate major, so the bar is ZERO dups. But it is ZERO dups in
 *   the PRODUCTION dependency closure only — the set of resolved packages an
 *   importer's `dependencies:`/`optionalDependencies:` roots actually reach
 *   through the snapshot graph, i.e. what can reach a bundle. A repo with no
 *   runtime `dependencies` (all tooling lives in `devDependencies`) has an
 *   empty closure, so its dev/test/publish-only duplicate majors (arborist,
 *   pacote, cacache, yargs, …) stay informational even when rolldown is
 *   present — they never enter bundle bytes. Any cross-major family INSIDE the
 *   closure is a hard failure there — collapse it (force the format-flips,
 *   `pnpm patch`-and-force the API-breaks). Rolldown use is detected from a
 *   rolldown (dev)dependency OR a rolldown config file (scripts/plugins that
 *   bundle). A non-bundling repo keeps the cross-major report informational
 *   (exit 0). A missing `@vowen-registry` redirect is always a hard failure
 *   the redirect is safe to add. No-ops when `pnpm-lock.yaml` is absent.
 *   Exit codes:
 *
 *   - 0 — no missing `@vowen-registry` redirect, and, rolldown repo, zero
 *     cross-major duplicates in the production closure.
 *   - 1 — a missing `@vowen-registry` redirect, a cross-major duplicate in the
 *     production closure of a rolldown repo, or a lockfile that is present yet
 *     unreadable, which is blindness rather than a clean tree.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { VOWEN_CATALOG_YAML, PNPM_LOCK } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import {
  parsePnpmLockfileText,
  readPnpmLockfile,
} from '../eco/pnpm-lockfile.mts'
import type { PnpmLockfileGraph } from '../eco/pnpm-lockfile.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export { collectProductionClosure } from '../eco/pnpm-lockfile.mts'

// Every `@vowen-registry/<name>` mention in a text — override values
// (`npm:@vowen-registry/x@1`), resolved package keys
// (`'@vowen-registry/x@1.0.0':`), importer specifiers, catalog entries. The
// captured <name> is the drop-in's basename; vowen-registry publishes each
// drop-in under its upstream package's name (a scoped upstream `@scope/pkg`
// is encoded `scope__pkg`).
const VOWEN_REGISTRY_NAME_RE = /@vowen-registry\/([A-Za-z0-9._-]+)/g

export interface DuplicateFamily {
  name: string
  majors: string[]
}

export interface UnredirectedDropIn {
  name: string
  dropIn: string
}

export interface ScanResult {
  bundledDuplicates: DuplicateFamily[]
  duplicates: DuplicateFamily[]
  unredirected: UnredirectedDropIn[]
}

// Rolldown config filenames a repo bundles from — scripts/plugins that use
// rolldown even without a direct package.json dep. Checked at repo root and
// under `.config/{vowen,repo}/`.
const ROLLDOWN_CONFIG_BASENAMES: readonly string[] = [
  'rolldown.config.mts',
  'rolldown.config.ts',
  'rolldown.config.mjs',
  'rolldown.config.js',
]

// True when the repo bundles with rolldown — a rolldown (dev)dependency, OR a
// rolldown config file used by its scripts/plugins. Either way it ships bundled
// output where every duplicate major costs real bytes, so dedup enforcement
// auto-activates — no opt-in flag, no config.
export function repoUsesRolldown(repoRoot: string): boolean {
  let pkgRaw: string | undefined
  try {
    pkgRaw = readFileSync(path.join(repoRoot, 'package.json'), 'utf8')
  } catch {
    pkgRaw = undefined
  }
  if (pkgRaw) {
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string> | undefined
      devDependencies?: Record<string, string> | undefined
    }
    if (pkg.dependencies?.['rolldown'] ?? pkg.devDependencies?.['rolldown']) {
      return true
    }
  }
  const dirs = [
    repoRoot,
    sharedConfigVowenPath(repoRoot),
    sharedConfigRepoPath(repoRoot),
  ]
  for (let i = 0, { length } = dirs; i < length; i += 1) {
    for (let j = 0, n = ROLLDOWN_CONFIG_BASENAMES.length; j < n; j += 1) {
      if (existsSync(path.join(dirs[i]!, ROLLDOWN_CONFIG_BASENAMES[j]!))) {
        return true
      }
    }
  }
  return false
}

// Reduce a semver-ish version string to its major component. A `0.x` package
// treats the MINOR as the breaking axis (semver's pre-1.0 rule), so
// `0.30.21` → `0.30` while `7.8.1` → `7`. Keeps a bare/odd version intact.
export function majorOf(version: string): string {
  const parts = version.split('.')
  const first = parts[0] ?? version
  if (first === '0' && parts.length > 1) {
    return `0.${parts[1]}`
  }
  return first
}

// A resolved version is semver-shaped when it starts with a digit. Git / tarball
// URL resolutions (`https://….tar.gz`, `git+ssh://…`) and other non-registry
// sources are NOT npm majors — they are source-pinned deps (e.g. a
// `packages/npm/<pkg>` drop-in testing against its upstream git tarball) that
// never reach the rolldown bundle, so they must not count toward cross-major
// dedup. Filtering them keeps the analysis to real registry majors.
export function isSemverVersion(version: string): boolean {
  return /^\d/.test(version)
}

// Decode a drop-in basename back to the upstream package name it hardens
// (vowen-registry's `scope__pkg` encoding for scoped upstreams).
function upstreamNameOf(dropIn: string): string {
  const sep = dropIn.indexOf('__')
  if (sep > 0) {
    return `@${dropIn.slice(0, sep)}/${dropIn.slice(sep + 2)}`
  }
  return dropIn
}

// Harvest the drop-in universe — every `@vowen-registry/<name>` mentioned in
// the given texts. Textual on purpose: the lockfile mentions drop-ins in
// override values, resolved package keys, and importer specifiers, and the
// vowen catalog in entry keys and npm: alias values; all of them attest that
// `@vowen-registry/<name>` exists as a published hardened package.
function collectDropInUniverse(texts: readonly string[]): Set<string> {
  const universe = new Set<string>()
  for (const text of texts) {
    for (const m of text.matchAll(VOWEN_REGISTRY_NAME_RE)) {
      universe.add(m[1]!)
    }
  }
  return universe
}

// Group a name → resolved-versions map into cross-major duplicate families,
// counting only the versions `isIncluded` accepts. Shared by the ALL-dups
// count (`isIncluded` always true) and the PRODUCTION-closure-gated count
// (`isIncluded` checks closure membership) so both walk the same reduction.
function computeDuplicateFamilies(
  byName: Map<string, Set<string>>,
  isIncluded: (name: string, version: string) => boolean,
): DuplicateFamily[] {
  const families: DuplicateFamily[] = []
  for (const [name, versions] of byName) {
    // Count registry semver resolutions only. A git or tarball URL resolution
    // is not an npm major and is excluded from cross-major dedup.
    const majors = [
      ...new Set(
        [...versions]
          .filter(isSemverVersion)
          .filter(version => isIncluded(name, version))
          .map(majorOf),
      ),
    ].toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    if (majors.length > 1) {
      families.push({ majors, name })
    }
  }
  families.sort((a, b) => a.name.localeCompare(b.name))
  return families
}

export interface ScanOptions {
  // Text of the synced vowen catalog
  // (`.config/pnpm-workspace.vowen.yaml`) when present — its
  // `@vowen-registry/*` entries extend the drop-in universe beyond what the
  // lockfile already resolves.
  vowenCatalogText?: string | undefined
}

export function scan(
  text: string,
  options?: ScanOptions | undefined,
): ScanResult {
  return scanLockfileGraph(parsePnpmLockfileText(text), options)
}

export function scanLockfileGraph(
  graph: PnpmLockfileGraph,
  options?: ScanOptions | undefined,
): ScanResult {
  const opts = { __proto__: null, ...options } as ScanOptions
  const { productionClosure: closure, versionsByName: byName } = graph

  const duplicates = computeDuplicateFamilies(byName, () => true)
  const bundledDuplicates = computeDuplicateFamilies(byName, (name, version) =>
    closure.has(`${name}@${version}`),
  )

  // A universe name still resolving from npm under its bare upstream name
  // means the hardened copy was never wired in for that copy — pnpm rewrites
  // every matching resolution when a redirect override is present, so a
  // surviving bare package key IS the missing redirect (a version-pin
  // override keeps the bare resolution and so still flags; only the
  // npm:@vowen-registry/... alias redirect clears it).
  const universe = collectDropInUniverse([
    graph.text,
    opts.vowenCatalogText ?? '',
  ])
  const unredirected: UnredirectedDropIn[] = []
  for (const dropIn of universe) {
    const name = upstreamNameOf(dropIn)
    if (byName.has(name)) {
      unredirected.push({ dropIn, name })
    }
  }
  unredirected.sort((a, b) => a.name.localeCompare(b.name))

  return { bundledDuplicates, duplicates, unredirected }
}

/**
 * What {@link reportDuplicateMajors} needs: both duplicate sets plus whether
 * the bundled set is a hard failure in this repo.
 */
export interface DuplicateMajorsReport {
  readonly bundledDuplicates: readonly DuplicateFamily[]
  readonly duplicates: readonly DuplicateFamily[]
  readonly enforce: boolean
}

/**
 * Write the cross-major duplicate report to stderr. Returns whether it is a
 * gate failure — only a bundling repo's PRODUCTION-closure duplicates are.
 */
export function reportDuplicateMajors(report: DuplicateMajorsReport): boolean {
  const { bundledDuplicates, duplicates, enforce } = report
  const gatedDuplicates = enforce ? bundledDuplicates : duplicates
  if (gatedDuplicates.length === 0) {
    if (enforce && duplicates.length > 0) {
      writeScriptStderr(
        `[check-dependencies-are-deduped] (${duplicates.length} cross-major ` +
          `dup${duplicates.length === 1 ? '' : 's'} are dev/test-only — not ` +
          `bundled, not enforced)\n`,
      )
    }
    return false
  }
  writeScriptStderr(
    `[check-dependencies-are-deduped] ${gatedDuplicates.length} package` +
      `${gatedDuplicates.length === 1 ? '' : 's'} resolved at >1 major ` +
      `(${enforce ? 'MUST collapse — this repo bundles with rolldown' : 'collapse candidates'}):\n`,
  )
  for (let i = 0, { length } = gatedDuplicates; i < length; i += 1) {
    const f = gatedDuplicates[i]!
    writeScriptStderr(`  ${f.name}: majors ${f.majors.join(', ')}\n`)
  }
  writeScriptStderr(
    `\nDrive duplicate majors to zero — force the format-flips, pnpm ` +
      `patch-and-force the API-breaks. See\n` +
      `.claude/skills/vowen/deduping-dependencies/SKILL.md.\n\n`,
  )
  return enforce
}

/**
 * Write the un-redirected hardened drop-in report to stderr. Returns whether
 * it is a gate failure — a missing redirect always is.
 */
export function reportUnredirectedDropIns(
  unredirected: readonly UnredirectedDropIn[],
): boolean {
  if (unredirected.length === 0) {
    return false
  }
  writeScriptStderr(
    `[check-dependencies-are-deduped] ${unredirected.length} package` +
      `${unredirected.length === 1 ? '' : 's'} with a @vowen-registry ` +
      `drop-in but no redirect:\n`,
  )
  for (let i = 0, { length } = unredirected; i < length; i += 1) {
    const f = unredirected[i]!
    writeScriptStderr(`  ${f.name} → @vowen-registry/${f.dropIn}\n`)
  }
  writeScriptStderr(
    `\nAdd the redirect to overrides: in pnpm-workspace.yaml (vowen-canonical\n` +
      `via VOWEN_CANONICAL_OVERRIDES). A @vowen-registry drop-in is audited +\n` +
      `soak-exempt — the redirect is always safe. See\n` +
      `.claude/skills/vowen/deduping-dependencies/SKILL.md.\n`,
  )
  return true
}

export function main(): void {
  const read = readPnpmLockfile(PNPM_LOCK)
  if (!read.ok) {
    if (read.problem === 'absent') {
      // No pnpm-lock.yaml — not an installed workspace, nothing to check.
      process.exitCode = 0
      return
    }
    // Blindness is not absence: a lockfile that cannot be read carries no
    // verdict, so say so instead of reporting zero duplicates.
    writeScriptStderr(
      `[check-dependencies-are-deduped] cannot read the lockfile — no dedup ` +
        `verdict.\n` +
        `  Where: ${PNPM_LOCK}\n` +
        `  Saw vs wanted: ${read.problem} (${read.reason}); wanted a readable ` +
        `pnpm-lock.yaml\n` +
        `  Fix: run \`pnpm install\` to regenerate the lockfile, then re-run ` +
        `this check.\n`,
    )
    process.exitCode = 1
    return
  }
  let vowenCatalogText: string | undefined
  try {
    vowenCatalogText = readFileSync(VOWEN_CATALOG_YAML, 'utf8')
  } catch {
    // Catalog absent (repo mid-transition / non-vowen checkout) — the
    // lockfile-learned drop-in universe still applies.
    vowenCatalogText = undefined
  }
  const { bundledDuplicates, duplicates, unredirected } = scanLockfileGraph(
    read.graph,
    { vowenCatalogText },
  )
  // Auto-gated on rolldown, no opt-in: a repo that bundles with rolldown pays
  // real bytes for every duplicate major IN ITS PRODUCTION CLOSURE, so there
  // ANY such cross-major family is a hard failure — the bar is zero dups
  // force the format-flips, patch-and-force the API-breaks. A dup outside
  // the closure (dev/test/publish-only tooling) never reaches bundle bytes, so
  // it stays informational even in a rolldown repo. A non-bundling repo keeps
  // the whole report informational.
  const enforce = repoUsesRolldown(path.dirname(PNPM_LOCK))
  const duplicatesFailed = reportDuplicateMajors({
    bundledDuplicates,
    duplicates,
    enforce,
  })
  const dropInsFailed = reportUnredirectedDropIns(unredirected)
  process.exitCode = duplicatesFailed || dropInsFailed ? 1 : 0
  return
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the lockfile for cross-major duplicates and un-redirected hardened drop-ins',
  help: 'Usage: node .vowen/scripts/check/dependencies-are-deduped.mts',
  json: 'result',
}

// Run only when invoked directly (CLI / CI), not when imported by the unit
// tests for `scan` — `main()` calls `process.exit`, which would tear down the
// test runner mid-suite.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
