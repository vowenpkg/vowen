/**
 * @file Guard against a package.json (npm) or Cargo.toml (crates.io) version
 *   pre-bumped MORE than one release ahead of what actually published — the
 *   skip-risk state that shipped the 1.4.3 → 1.4.4 gap (package.json pre-bumped
 *   to 1.4.3, then the release bumped 1.4.3 → 1.4.4, so 1.4.3 was never
 *   published). The release workflow OWNS the bump; the manifest should sit at
 *   the last published version (or at most one pending bump / a `-prerelease`
 *   hint above it). Reads the registry's current published release line (npm
 *   packument versions, crates.io `max_stable_version`) and fails only when the
 *   manifest is ahead by more than a single valid bump. Both manifests are
 *   checked when both are present (a multi-crate `cargo workspace` checks every
 *   publishable crate). Fail-OPEN: no published version (first release /
 *   registry unreachable), a private/unpublishable package, no cargo toolchain,
 *   or any crash skips rather than false-fails, so a lint/type CI lane offline
 *   never trips it. Usage:
 *   node scripts/vowen/check/version-is-not-ahead-of-published.mts.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { gt, lte } from '@fleet/lib-stable/versions/compare'

import { nextChangelogVersion } from '../changelog/commits.mts'
import { REPO_ROOT } from '../paths.mts'
import { fetchPublishedVersion } from '../registry/cargo/registry.mts'
import { readPublishableCargoPackages } from '../registry/cargo/shared.mts'
import { fetchPublishedState } from '../registry/npm/registry.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

interface PackageJsonShape {
  name?: string | undefined
  private?: boolean | undefined
  version?: string | undefined
}

export interface VersionAheadInput {
  manifestVersion: string
  publishedVersion: string | undefined
  npmPlaceholderOnly?: boolean | undefined
}

export interface VersionAheadResult {
  ok: boolean
  reason: string
}

export interface ManifestLineInput {
  latest: string | undefined
  manifestVersion: string
  versions: readonly string[]
}

export function publishedVersionForManifestLine(
  input: ManifestLineInput,
): string | undefined {
  const opts = { __proto__: null, ...input } as ManifestLineInput
  const manifestMajor = opts.manifestVersion.split('.')[0]!
  let newestOnLine: string | undefined
  for (const version of opts.versions) {
    if (version.split('.')[0] !== manifestMajor) {
      continue
    }
    if (!newestOnLine || gt(version, newestOnLine)) {
      newestOnLine = version
    }
  }
  return newestOnLine ?? opts.latest
}

/**
 * Decide whether the manifest version is safely close to the published version.
 * Pure — the test drives it directly. OK when: nothing published yet
 * (fail-open), the manifest is at or behind published (equal/behind is not a
 * skip), or the manifest is EXACTLY one valid bump (patch/minor/major) above
 * published (a single pending release or a `-prerelease` hint). FAIL only when
 * the manifest is ahead by MORE than one release — the versions between it and
 * published get skipped.
 */
export function evaluateVersionAhead(
  input: VersionAheadInput,
): VersionAheadResult {
  const opts = { __proto__: null, ...input } as VersionAheadInput
  const published = opts.publishedVersion
  if (!published) {
    return {
      ok: true,
      reason:
        'no published version (first release or registry unreachable) — nothing to compare',
    }
  }
  const core = opts.manifestVersion.split('-')[0]!.split('+')[0]!
  if (
    opts.npmPlaceholderOnly === true &&
    published === '0.0.0' &&
    /^\d+\.\d+\.\d+-prerelease$/u.test(opts.manifestVersion)
  ) {
    return {
      ok: true,
      reason: `manifest ${core} is the selected first npm release above the 0.0.0 reservation seed`,
    }
  }
  if (lte(core, published)) {
    return {
      ok: true,
      reason: `manifest ${core} is at or behind published ${published}`,
    }
  }
  const pending = [
    nextChangelogVersion(published, 'patch'),
    nextChangelogVersion(published, 'minor'),
    nextChangelogVersion(published, 'major'),
  ]
  if (pending.includes(core)) {
    return {
      ok: true,
      reason: `manifest ${core} is a single pending bump above published ${published}`,
    }
  }
  return {
    ok: false,
    reason:
      `manifest ${core} is more than one release ahead of published ${published} — ` +
      `the version(s) between get skipped (a pre-bump). The release workflow owns ` +
      `the bump; restore package.json to ${published} (or a single pending bump / ` +
      `a ${published}-derived X.Y.Z-prerelease hint).`,
  }
}

async function checkNpm(): Promise<void> {
  const pkgPath = path.join(REPO_ROOT, 'package.json')
  if (!existsSync(pkgPath)) {
    return
  }
  let pkg: PackageJsonShape
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageJsonShape
  } catch {
    return
  }
  if (!pkg.version || !pkg.name || pkg.private === true) {
    return
  }
  const publishedState = await fetchPublishedState(pkg.name)
  const published = publishedVersionForManifestLine({
    latest: publishedState.latest,
    manifestVersion: pkg.version,
    versions: publishedState.versions,
  })
  const result = evaluateVersionAhead({
    manifestVersion: pkg.version,
    npmPlaceholderOnly:
      publishedState.versions.length === 1 &&
      publishedState.versions[0] === '0.0.0',
    publishedVersion: published,
  })
  if (!result.ok) {
    logger.fail(`version-is-not-ahead-of-published (npm): ${result.reason}`)
    process.exitCode = 1
  }
}

/**
 * The crates.io twin. Every publishable crate's version (resolved via `cargo
 * metadata`, so `[workspace.package]` inheritance is applied) must not be more
 * than one release ahead of what that crate published on crates.io. Fail-OPEN
 * when there is no Cargo.toml, no cargo toolchain, no publishable package, or
 * `cargo metadata` is unreadable — a skip, never a false-fail.
 */
async function checkCargo(): Promise<void> {
  if (!existsSync(path.join(REPO_ROOT, 'Cargo.toml'))) {
    return
  }
  // Fail-open (skip) on no cargo toolchain / unparseable metadata.
  const packages = await readPublishableCargoPackages().catch(() => undefined)
  if (!packages) {
    return
  }
  // Every publishable crate is checked against ITS OWN crates.io history; the
  // reads are independent, so run them together.
  const checked = await Promise.all(
    packages.map(async pkg => ({
      __proto__: null,
      name: pkg.name,
      result: evaluateVersionAhead({
        manifestVersion: pkg.version,
        publishedVersion: await fetchPublishedVersion(pkg.name),
      }),
    })),
  )
  for (let i = 0, { length } = checked; i < length; i += 1) {
    const entry = checked[i]!
    if (!entry.result.ok) {
      logger.fail(
        `version-is-not-ahead-of-published (cargo:${entry.name}): ${entry.result.reason}`,
      )
      process.exitCode = 1
    }
  }
}

export async function main(): Promise<void> {
  await checkNpm()
  await checkCargo()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the npm/cargo manifest version is at most one bump ahead of the published registry version',
  help: 'Usage: node scripts/vowen/check/version-is-not-ahead-of-published.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    try {
      await main()
    } catch (e) {
      logger.error(e)
      // Fail-open: a crash in the check must not block an otherwise-valid push.
      process.exitCode = 0
    }
  }, SCRIPT_META)
}
