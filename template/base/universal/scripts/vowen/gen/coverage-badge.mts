#!/usr/bin/env node
/**
 * @file Regenerate the repo-local coverage badge from the latest coverage run.
 *   Reads cumulative executable coverage from
 *   `.cache/vowen/coverage/coverage-summary.json`, using JavaScript line
 *   coverage when the aggregate is absent. Renders the optimized badge SVG to
 *   `assets/repo/coverage.svg`, and migrates a README still carrying an
 *   older badge line — the retired shields.io badge, the legacy pre-badges/
 *   asset path, the `![]` markdown form, or a relative-src `<img>` — to the
 *   current dimensioned `<img>` at the asset's absolute raw-GitHub url (the
 *   only src that also renders on the npm package page). Part of the pre-bump
 *   wave:
 *   after `pnpm run cover` passes, run this to refresh the badge, then commit
 *   it. `coverage-badge-is-current` (in `check --all`) fails the gate if the
 *   badge drifts from the coverage data, so this is the canonical way to fix
 *   it. Usage: node scripts/vowen/gen/coverage-badge.mts [--check], no flag
 *   write assets/repo/coverage.svg (and README.md when migrating).
 *   --check exit 1 if the badge WOULD change (dry-run; mirrors the check). Exit
 *   codes: 0 — badge written (or already current under --check); 1 — no
 *   coverage data (run `pnpm run cover` first), no badge in README, or (under
 *   --check) the badge is stale.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import {
  badgeAssetPath,
  coverageBadgeSvg,
  migrateReadmeBadge,
  parseBadgeSvgValue,
  readCoveragePct,
  readmeBadgeForm,
  wrapCoverageBadgeReference,
} from '../lib/coverage-badge.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  isPublishedPackage,
  missingGitHubSlugMessage,
  repoGitHubSlug,
} from '../github/raw-url.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface MakeCoverageBadgeConfig {
  referenceOnly?: boolean | undefined
  // Dry-run: report staleness via the exit code, write nothing.
  check?: boolean | undefined
  // The repo to operate on. main() passes REPO_ROOT; tests pass a tmp repo.
  repoRoot: string
}

/**
 * Regenerate (or, under `check`, verify) the repo-local coverage badge.
 * Returns the process exit code: 0 on success/current, 1 on a missing
 * precondition or (under `check`) a stale badge.
 */
function resolveBadgeSvg(config: MakeCoverageBadgeConfig) {
  const cfg = { __proto__: null, ...config }
  const svgPath = badgeAssetPath(cfg.repoRoot)
  const currentSvg = existsSync(svgPath)
    ? readFileSync(svgPath, 'utf8')
    : undefined
  if (cfg.referenceOnly && currentSvg === undefined) {
    logger.error(
      'gen/coverage-badge: existing SVG missing for reference-only update. Generate the coverage badge first.',
    )
    return undefined
  }
  const pct = readCoveragePct(cfg.repoRoot)
  if (!cfg.referenceOnly && pct === undefined) {
    logger.error(
      'gen/coverage-badge: no coverage data at .cache/vowen/coverage/coverage-summary.json. Run `pnpm run cover` first (the json-summary reporter emits it), then re-run.',
    )
    return undefined
  }
  const nextSvg = cfg.referenceOnly ? currentSvg! : coverageBadgeSvg(pct)
  const value = parseBadgeSvgValue(nextSvg) ?? 'unchanged'
  return { __proto__: null, svgPath, currentSvg, nextSvg, value }
}

export function makeCoverageBadge(config: MakeCoverageBadgeConfig): number {
  const cfg = { __proto__: null, check: false, ...config }
  const readmePath = path.join(cfg.repoRoot, 'README.md')
  if (!existsSync(readmePath)) {
    logger.error(
      'gen/coverage-badge: no README.md at the repo root — nothing to update.',
    )
    return 1
  }
  const readme = readFileSync(readmePath, 'utf8')
  if (!readmeBadgeForm(readme)) {
    logger.error(
      'gen/coverage-badge: README.md has no coverage badge (nor a migratable retired form) to update. Add the canonical badge line (see template/README.md) or remove this from the bump wave.',
    )
    return 1
  }
  const state = resolveBadgeSvg(cfg)
  if (!state) {
    return 1
  }
  const { svgPath, currentSvg, nextSvg, value } = state
  // A published package's README ref is an absolute raw-GitHub url so the badge
  // renders on the npm package page too, which makes the repo slug a hard
  // requirement there, not a nice-to-have. No relative fallback: it would
  // silently reship the broken npm image this url exists to fix. A private
  // package has no registry page, so it keeps the relative path — the absolute
  // form would break it, since a private repo's raw url is not served
  // anonymously.
  let slug: string | undefined
  if (isPublishedPackage(cfg.repoRoot)) {
    slug = repoGitHubSlug(cfg.repoRoot)
    if (slug === undefined) {
      logger.error(
        `gen/coverage-badge: ${missingGitHubSlugMessage(cfg.repoRoot)}`,
      )
      return 1
    }
  }
  const nextReadme = cfg.referenceOnly
    ? wrapCoverageBadgeReference(readme)
    : migrateReadmeBadge(readme, slug, nextSvg)
  if (nextSvg === currentSvg && nextReadme === readme) {
    if (!cfg.check) {
      logger.success(`gen/coverage-badge: badge already current at ${value}.`)
    }
    return 0
  }
  if (cfg.check) {
    logger.error(
      `gen/coverage-badge: the coverage badge is stale (coverage is ${value}). Run \`node scripts/vowen/gen/coverage-badge.mts\` and commit.`,
    )
    return 1
  }
  mkdirSync(path.dirname(svgPath), { recursive: true })
  if (!cfg.referenceOnly) {
    writeThroughMirrorLock(svgPath, nextSvg)
  }
  if (nextReadme !== readme) {
    writeThroughMirrorLock(readmePath, nextReadme)
    logger.success(
      'gen/coverage-badge: migrated the README badge line to the local asset reference.',
    )
  }
  logger.success(
    `gen/coverage-badge: coverage badge set to ${value} (assets/repo/coverage.svg).`,
  )
  return 0
}

export function main(): void {
  const repoIndex = process.argv.indexOf('--repo')
  const repoArgument = process.argv[repoIndex + 1]
  if (repoIndex >= 0 && (!repoArgument || repoArgument.startsWith('--'))) {
    throw new Error(
      'gen/coverage-badge: --repo needs a repository path. Supply the target checkout directory.',
    )
  }
  process.exitCode = makeCoverageBadge({
    check: process.argv.includes('--check'),
    referenceOnly: process.argv.includes('--reference-only'),
    repoRoot: repoIndex < 0 ? REPO_ROOT : path.resolve(repoArgument!),
  })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'regenerate the repo-local coverage badge from the latest coverage run',
  help: `Usage: node scripts/vowen/gen/coverage-badge.mts [flags]
  --check  exit 1 when the badge would change instead of writing
  --reference-only  update README markup using the existing SVG bytes
  --repo <path>  target a repository checkout instead of this repository`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
