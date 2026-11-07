/**
 * @file Version-bump orchestration for the cargo-publish CI path: derive the
 *   next version + CHANGELOG section from the Conventional Commits since the
 *   LAST RELEASED version (the shared lib/release-anchor.mts chain bound to
 *   crates.io — tag → Cargo.toml version-flip commit → crates.io publish time,
 *   else stop loud, never widen to an older tag — feeding the registry-agnostic
 *   lib/changelog.mts helpers, the same ones scripts/vowen/release/bump/run.mts
 *   uses), write the version into Cargo.toml (`[workspace.package]` if present,
 *   else `[package]`) with a table-scoped replace that never touches dependency
 *   versions, prepend the CHANGELOG section, then commit the changed files
 *   (Cargo.toml, CHANGELOG.md, and Cargo.lock if it changed) via the GitHub
 *   git-objects API for a signed commit without a local GPG key. No dist/
 *   rebuild step, unlike npm — cargo builds from source at publish time.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { escapeRegExp } from '@fleet/lib-stable/regexps/escape'
import { gt } from '@fleet/lib-stable/versions/compare'

import {
  changelogCommitBumpLevel,
  changelogVersionHint,
  nextChangelogVersion,
} from '../../changelog/commits.mts'
import type { BumpLevel, ConventionalCommit } from '../../changelog/commits.mts'
import { changelogHeading } from '../../changelog/compose.mts'
import {
  changelogSectionHasEntries,
  composeChangelogSectionFromCommits,
  promoteChangelogUnreleasedSection,
} from '../../changelog/compose.mts'
import { changelogRepoUrl } from '../../changelog/links.mts'
import { commitViaGithubApi } from '../../lib/commit-via-github-api.mts'
import { headingLines } from '../../lib/markdown-ast.mts'
import {
  deriveReleaseCommits,
  describeAnchor,
} from '../../lib/release-anchor.mts'
import { ensurePublishedReleaseHistory } from '../../lib/release-history.mts'
import {
  discardReleaseBranch,
  openReleaseBranch,
  resolveReleaseEnv,
} from '../release-branch.mts'
import { logger, rootPath, runCapture } from '../shared.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import {
  fetchPreviousSameMajorCrateSource,
  fetchPublishedAt,
  fetchPublishedVersionChecked,
} from './registry.mts'
import { readCargoPackage, readPublishableCargoPackages } from './shared.mts'

import type {
  ReleaseAnchor,
  ReleaseDerivation,
  ReleaseLane,
} from '../../lib/release-anchor.mts'
import type { BumpResult } from '../release-branch.mts'
import type { CargoPackage } from './shared.mts'

/**
 * The `version = "…"` value scoped to a specific TOML `table`
 * (`workspace.package` or `package`), or undefined when the table or its
 * version line isn't found. The reading twin of `replaceCargoVersion`, with
 * the same table-scoped line scan so a dependency version can never match.
 * Pure — exported for tests.
 */
export function readCargoVersion(
  raw: string,
  table: string,
): string | undefined {
  const lines = raw.split(/\r?\n/)
  const headerRe = new RegExp(`^\\s*\\[\\s*${escapeRegExp(table)}\\s*\\]\\s*$`)
  let start = -1
  for (let i = 0, { length } = lines; i < length; i += 1) {
    if (headerRe.test(lines[i]!)) {
      start = i
      break
    }
  }
  if (start === -1) {
    return undefined
  }
  for (let i = start + 1, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    // The version must live in THIS table — stop at the next table header.
    if (/^\s*\[/.test(line)) {
      break
    }
    const m = /^\s*version\s*=\s*"([^"]*)"/.exec(line)
    if (m) {
      return m[1]
    }
  }
  return undefined
}

/**
 * A Cargo manifest's release version: `[workspace.package]` version when
 * present (workspace-inherited), else the `[package]` version. Pure —
 * exported for tests.
 */
export function cargoManifestVersion(raw: string): string | undefined {
  return (
    readCargoVersion(raw, 'workspace.package') ??
    readCargoVersion(raw, 'package')
  )
}

/**
 * The repo-relative path of the manifest whose version flip marks a release:
 * the workspace-root Cargo.toml when its `[workspace.package]` carries the
 * version, else the crate's own manifest. Mirrors `runBump`'s write-side
 * preference so the anchor probe reads the same file the bump writes.
 */
export function cargoVersionManifestPath(
  pkg: CargoPackage,
  cwd: string = rootPath,
): string {
  const rootCargoToml = path.join(cwd, 'Cargo.toml')
  if (
    existsSync(rootCargoToml) &&
    readCargoVersion(readFileSync(rootCargoToml, 'utf8'), 'workspace.package')
  ) {
    return 'Cargo.toml'
  }
  return path.relative(cwd, pkg.manifestPath)
}

/**
 * The cargo binding of the shared anchor chain (lib/release-anchor.mts): the
 * version flip lives in Cargo.toml (`[workspace.package]` else `[package]`),
 * the publish ledger is crates.io (`max_stable_version` + per-version
 * `created_at`).
 */
export function cargoReleaseLane(
  pkg: CargoPackage,
  cwd: string = rootPath,
): ReleaseLane {
  return {
    fetchLatest: () => fetchPublishedVersionChecked(pkg.name),
    fetchPublishedAt: version => fetchPublishedAt(pkg.name, version),
    manifestPath: cargoVersionManifestPath(pkg, cwd),
    prepareHistory: async (currentVersion, releaseCwd) =>
      await ensurePublishedReleaseHistory({
        currentVersion,
        cwd: releaseCwd,
        readSource: () =>
          fetchPreviousSameMajorCrateSource(pkg.name, currentVersion),
      }),
    parseManifestVersion: cargoManifestVersion,
  }
}

/**
 * THE single cargo-lane derivation code path for a release's commit set — the
 * shared chain bound to crates.io. Returns `undefined` when a previous
 * release exists but no anchor resolves, or when crates.io is unreachable
 * offline the released base cannot be confirmed — never widen to an older
 * tag.
 */
export async function deriveCargoReleaseCommits(config: {
  cwd?: string | undefined
  pkg: CargoPackage
}): Promise<ReleaseDerivation | undefined> {
  const { cwd = rootPath, pkg } = { __proto__: null, ...config } as {
    cwd?: string | undefined
    pkg: CargoPackage
  }
  return await deriveReleaseCommits({
    cwd,
    lane: cargoReleaseLane(pkg, cwd),
    manifestVersion: pkg.version,
  })
}

/**
 * Replace the `version = "X.Y.Z"` line scoped to a specific TOML `table`
 * (`workspace.package` or `package`) — never a dependency version. Finds the
 * table header, then the first `version = "…"` line before the next table
 * header, and rewrites only that. Returns the new text, or undefined when the
 * table or its version line isn't found, so the caller can try the next table.
 * A dependency version (`foo = { version = "1" }`) never matches: the line must
 * START with `version =`. Pure — exported for tests.
 */
export function replaceCargoVersion(
  raw: string,
  table: string,
  nextVersion: string,
): string | undefined {
  const lines = raw.split(/\r?\n/)
  const headerRe = new RegExp(`^\\s*\\[\\s*${escapeRegExp(table)}\\s*\\]\\s*$`)
  let start = -1
  for (let i = 0, { length } = lines; i < length; i += 1) {
    if (headerRe.test(lines[i]!)) {
      start = i
      break
    }
  }
  if (start === -1) {
    return undefined
  }
  for (let i = start + 1, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    // The version must live in THIS table — stop at the next table header.
    if (/^\s*\[/.test(line)) {
      break
    }
    // Capture a `version = "X"` line as (indent+key+open-quote)(value)(close-quote+rest).
    const m = /^(\s*version\s*=\s*")([^"]*)(".*)$/.exec(line)
    if (m) {
      lines[i] = `${m[1]}${nextVersion}${m[3]}`
      return lines.join('\n')
    }
  }
  return undefined
}

/**
 * Insert a new CHANGELOG section above the first existing `## ` version heading
 * after the file's intro. When the file has no version sections yet, append
 * after a trailing blank line. Mirrors scripts/vowen/release/bump/run.mts. Pure
 * — exported for tests.
 */
export function insertChangelogVersionSection(
  existing: string,
  section: string,
): string {
  const lines = existing.split(/\r?\n/)
  const firstHeading = headingLines(existing, 2)[0] ?? -1
  if (firstHeading === -1) {
    return `${existing.replace(/\s*$/, '')}\n\n${section}\n`
  }
  const before = lines.slice(0, firstHeading).join('\n').replace(/\s*$/, '')
  const after = lines.slice(firstHeading).join('\n')
  return `${before}\n\n${section}\n\n${after}`
}

/**
 * What the version resolution concluded: the bump level to apply, the exact
 * version a committed hint named, and the operator line explaining an accepted
 * hint. `error` means stop.
 *
 * Note: the hinted version is absent when the level derives one instead.
 */
interface CargoBumpLevelResolution {
  error?: string | undefined
  hintedVersion?: string | undefined
  level?: BumpLevel | undefined
  note?: string | undefined
}

function resolveCargoNightlyBump(config: {
  base: string
  nightlyVersion: string
  pkgVersion: string
  releaseAs?: string | undefined
}): CargoBumpLevelResolution {
  const { base, nightlyVersion, pkgVersion, releaseAs } = config
  if (releaseAs !== undefined) {
    return { error: 'Nightly version conflicts with --release-as.' }
  }
  // Match the stable target, UTC date, and positive nightly sequence.
  const match = /^(\d+\.\d+\.\d+)-nightly\.(\d{8})\.([1-9]\d*)$/u.exec(
    nightlyVersion,
  )
  if (!match || !gt(nightlyVersion, base)) {
    return {
      error: `Invalid Cargo nightly ${nightlyVersion}; wanted X.Y.Z-nightly.YYYYMMDD.N ahead of ${base}.`,
    }
  }
  const targetParts = match[1]!.split('.')
  const baseParts = base.split('.')
  if (
    targetParts[0] !== baseParts[0] &&
    pkgVersion !== `${match[1]}-prerelease`
  ) {
    return {
      error: 'Major Cargo nightlies require a committed prerelease hint.',
    }
  }
  return {
    hintedVersion: nightlyVersion,
    level:
      targetParts[0] !== baseParts[0]
        ? 'major'
        : targetParts[1] === baseParts[1]
          ? 'patch'
          : 'minor',
    note: `Cargo nightly target: ${nightlyVersion}.`,
  }
}

/**
 * Resolve which bump the release applies: the `--release-as` flag wins, else a
 * committed `X.Y.Z-prerelease` hint names the exact target, else the
 * commit-type heuristic. MAJOR is never DERIVED — it needs the explicit
 * `--release-as major` signal. A hint at or below the released base stops: a
 * crates.io version is PERMANENT, so it would re-publish or move backward.
 */
function resolveCargoBumpLevel(config: {
  anchor: ReleaseAnchor
  base: string
  commits: readonly ConventionalCommit[]
  nightlyVersion?: string | undefined
  pkgVersion: string
  releaseAs?: string | undefined
}): CargoBumpLevelResolution {
  const cfg = { __proto__: null, ...config } as typeof config
  const { releaseAs } = cfg
  if (cfg.nightlyVersion !== undefined) {
    return resolveCargoNightlyBump({
      base: cfg.base,
      nightlyVersion: cfg.nightlyVersion,
      pkgVersion: cfg.pkgVersion,
      releaseAs,
    })
  }
  if (typeof releaseAs === 'string') {
    if (
      releaseAs !== 'major' &&
      releaseAs !== 'minor' &&
      releaseAs !== 'patch'
    ) {
      return {
        error: `--release-as must be one of major | minor | patch (got "${releaseAs}").`,
      }
    }
    return { level: releaseAs }
  }
  const hinted = changelogVersionHint(cfg.pkgVersion)
  if (hinted) {
    // A `X.Y.Z-prerelease` hint names the exact release target: the human
    // pre-committed the version as a repo artifact instead of leaning on the
    // heuristic. A MAJOR hint is accepted on that basis, matching the npm
    // bump - a committed version is a declaration, not a major DERIVED from
    // commit markers, and the derived case still fails loud below.
    if (!gt(hinted, cfg.base)) {
      return {
        error:
          `Version hint ${cfg.pkgVersion} names ${hinted}, which is not ahead of the ` +
          `last released version ${cfg.base} — it would re-publish or move backward. ` +
          `Name a version greater than ${cfg.base}.`,
      }
    }
    return {
      hintedVersion: hinted,
      level: 'patch',
      note:
        `Version hint found: ${cfg.pkgVersion} → releasing as ${hinted} ` +
        `(hint overrides the commit-type heuristic).`,
    }
  }
  const level = changelogCommitBumpLevel(cfg.commits)
  if (level === 'major') {
    return {
      error:
        `Breaking commit(s) found since ${describeAnchor(cfg.anchor)} — ` +
        'a MAJOR bump requires an explicit human decision. Re-run with ' +
        '--release-as major, or --release-as minor|patch if the breaking ' +
        'marker is wrong.',
    }
  }
  if (!level) {
    return {
      error:
        `No user-visible commits since ${describeAnchor(cfg.anchor)} — ` +
        'nothing to release (feat / fix / perf / revert only). Land a ' +
        'user-visible change, or pass --release-as <major|minor|patch> to force.',
    }
  }
  return { level }
}

/**
 * The CHANGELOG section this release publishes plus the changelog text it is
 * inserted into. The accrued `## [Unreleased]` section is preferred — it is the
 * reliable source in a squash-history repo — with commit-derivation as the
 * fallback. `error` means the section carries no user-visible entries.
 */
function composeCargoChangelogSection(config: {
  commits: readonly ConventionalCommit[]
  date: string
  existingChangelog: string
  nextVersion: string
  repoUrl: string | undefined
}):
  | {
      baseChangelog: string
      error?: undefined
      promoted: boolean
      section: string
    }
  | { error: string } {
  const cfg = { __proto__: null, ...config } as typeof config
  const versionHeading = changelogHeading(
    cfg.nextVersion,
    cfg.date,
    cfg.repoUrl,
  )
  const promoted = cfg.existingChangelog
    ? promoteChangelogUnreleasedSection(cfg.existingChangelog, versionHeading)
    : undefined
  const section = promoted
    ? promoted.section
    : composeChangelogSectionFromCommits({
        commits: cfg.commits,
        date: cfg.date,
        repoUrl: cfg.repoUrl,
        version: cfg.nextVersion,
      })
  if (!changelogSectionHasEntries(section)) {
    return {
      error:
        `[cargo bump] the CHANGELOG for ${cfg.nextVersion} has no user-visible ` +
        'entries (only internal/chore commits, or a squash collapsed the ' +
        'history). Add the changes under "## [Unreleased]" in CHANGELOG.md, ' +
        'then re-run.',
    }
  }
  return {
    baseChangelog: promoted ? promoted.changelog : cfg.existingChangelog,
    promoted: Boolean(promoted),
    section,
  }
}

/**
 * Which manifest carries the version, and its rewritten text. The
 * workspace-inherited version (`[workspace.package]` in the workspace-root
 * Cargo.toml) is preferred; the crate's own `[package]` version is the
 * fallback. Nothing is written here.
 */
function resolveCargoVersionWrite(config: {
  manifestPath: string
  nextVersion: string
  rootPath: string
}): { content: string; error?: undefined; path: string } | { error: string } {
  const cfg = { __proto__: null, ...config } as typeof config
  const rootCargoToml = path.join(cfg.rootPath, 'Cargo.toml')
  if (existsSync(rootCargoToml)) {
    const updated = replaceCargoVersion(
      readFileSync(rootCargoToml, 'utf8'),
      'workspace.package',
      cfg.nextVersion,
    )
    if (updated !== undefined) {
      return { content: updated, path: rootCargoToml }
    }
  }
  const updated = replaceCargoVersion(
    readFileSync(cfg.manifestPath, 'utf8'),
    'package',
    cfg.nextVersion,
  )
  if (updated === undefined) {
    return {
      error:
        '[cargo bump] could not find a version line under [workspace.package] ' +
        'or [package] to bump.',
    }
  }
  return { content: updated, path: cfg.manifestPath }
}

/**
 * Refresh Cargo.lock to the bumped workspace version, then commit exactly the
 * files git reports as changed (Cargo.toml, CHANGELOG.md, and Cargo.lock when
 * it moved) through the GitHub git-objects API, so the commit is verified /
 * SIGNED without a GPG key. The commit lands on a throwaway
 * `cargo-publish-v<version>` branch, NOT main: the caller fast-forwards main
 * before tagging and upload. A failed upload burns that version and tag, so
 * the next attempt uses a new version. Returns undefined when the bump changed
 * nothing.
 */
async function commitCargoBumpOnReleaseBranch(config: {
  nextVersion: string
}): Promise<BumpResult | undefined> {
  const cfg = { __proto__: null, ...config } as typeof config
  const { nextVersion } = cfg
  // Refresh Cargo.lock to the new workspace-member version, not registry deps,
  // so the later `cargo publish --locked` doesn't fail on a stale lock.
  if (existsSync(path.join(rootPath, 'Cargo.lock'))) {
    const lock = await runCapture('cargo', ['update', '--workspace'], rootPath)
    if (lock.code !== 0) {
      logger.warn(
        `[cargo bump] cargo update --workspace exited ${lock.code}; Cargo.lock ` +
          'may be stale.',
      )
    }
  }
  const diff = await runCapture('git', ['diff', '--name-only'], rootPath)
  const files = diff.stdout
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
  if (files.length === 0) {
    logger.log('[cargo bump] no changes from the bump — nothing to commit.')
    return undefined
  }
  const env = resolveReleaseEnv()
  const commitFiles = files.map(p => ({
    __proto__: null,
    content: readFileSync(path.join(rootPath, p), 'utf8'),
    path: p,
  }))
  const parent = await runCapture('git', ['rev-parse', 'HEAD'], rootPath)
  const baseTree = await runCapture(
    'git',
    ['rev-parse', 'HEAD^{tree}'],
    rootPath,
  )
  const parentSha = parent.stdout.trim()
  const releaseBranch = await openReleaseBranch({
    channel: 'cargo',
    env,
    parentSha,
    version: nextVersion,
  })
  try {
    const sha = await commitViaGithubApi({
      baseTreeSha: baseTree.stdout.trim(),
      branch: releaseBranch.branch,
      files: commitFiles,
      message: `chore: bump version to ${nextVersion}`,
      parentSha,
      repo: env.repo,
      token: env.token,
    })
    await runCapture('git', ['fetch', 'origin', releaseBranch.branch], rootPath)
    await runCapture('git', ['reset', '--hard', sha], rootPath)
    logger.success(
      `[cargo bump] ${nextVersion} committed ${sha.slice(0, 7)} on ` +
        `${releaseBranch.branch} via the release App.`,
    )
    return { releaseBranch, sha }
  } catch (e) {
    await discardReleaseBranch(releaseBranch)
    throw e
  }
}

/**
 * CI bump step (the workflow runs `cargo-publish.mts --bump`).
 * Derives the next version + CHANGELOG section from the Conventional Commits,
 * writes them into Cargo.toml + CHANGELOG.md (and refreshes Cargo.lock to the
 * new workspace version), then commits the changed files via the GitHub
 * git-objects API so the commit is verified/SIGNED without a GPG key —
 * authenticated with the in-house release APP token (RELEASE_APP_TOKEN /
 * GH_TOKEN, set by the workflow's app-token minter, NOT the default
 * github.token). The commit lands on a throwaway `cargo-publish-v<version>`
 * branch (NOT main): the caller fast-forwards main before tagging and upload.
 * A failed upload burns that version and tag, so the next attempt bumps again.
 * Resets the checkout to the new commit so the publish runs against
 * the bumped tree, and returns the branch + tip SHA for the caller to promote /
 * discard. Unlike npm there is no dist/ rebuild — cargo builds from source at
 * publish time.
 */
export async function runBump(config: {
  nightlyVersion?: string | undefined
  packageName?: string | undefined
  releaseAs?: string | undefined
}): Promise<BumpResult | undefined> {
  const cfg = { __proto__: null, ...config } as {
    nightlyVersion?: string | undefined
    packageName?: string | undefined
    releaseAs?: string | undefined
  }
  const { releaseAs } = cfg
  if (cfg.nightlyVersion) {
    const publishable = await readPublishableCargoPackages()
    if (publishable.length !== 1) {
      throw new Error(
        `Cargo nightly requires one publishable crate. Where: Cargo workspace. Saw ${publishable.length}; wanted 1. Fix: add ordered prerelease dependency handling before enabling this workspace.`,
      )
    }
  }
  const pkg = await readCargoPackage(cfg.packageName)

  // ONE derivation resolves the released base (crates.io latest + last tag,
  // NEVER the Cargo.toml version — a pre-bumped manifest would otherwise skip
  // a version), the range anchor, and the commit set — the shared chain that
  // never silently widens to an older tag.
  const derivation = await deriveCargoReleaseCommits({ pkg })
  if (!derivation) {
    logger.fail(
      `Cannot anchor the changelog range: crates.io is unreachable, or the previous ` +
        `release's v-tag / version-flip commit / publish time is missing.\n` +
        `  Fix: re-run online, or restore the previous release's tag ` +
        `(git tag v<version> <release-commit> && git push origin --tags).`,
    )
    process.exitCode = 1
    return
  }
  const { anchor, base, commits } = derivation
  // Version resolution: the --release-as flag wins, else a committed
  // `X.Y.Z-prerelease` hint names the exact target, else the commit-type
  // heuristic. MAJOR is never derived — it needs the explicit --release-as
  // major signal (agent runs are hook-gated on the user's typed authorization;
  // CI on the dispatch input).
  const resolved = resolveCargoBumpLevel({
    anchor,
    base,
    commits,
    nightlyVersion: cfg.nightlyVersion,
    pkgVersion: pkg.version,
    releaseAs,
  })
  if (resolved.error !== undefined || !resolved.level) {
    logger.fail(resolved.error ?? 'No bump level resolved.')
    process.exitCode = 1
    return
  }
  if (resolved.note) {
    logger.log(resolved.note)
  }
  const { level } = resolved

  const nextVersion =
    resolved.hintedVersion ?? nextChangelogVersion(base, level)
  const repoUrl = changelogRepoUrl(pkg.repository)
  const date = new Date().toISOString().slice(0, 10)
  const changelogPath = path.join(rootPath, 'CHANGELOG.md')
  const composed = composeCargoChangelogSection({
    commits,
    date,
    existingChangelog: existsSync(changelogPath)
      ? readFileSync(changelogPath, 'utf8')
      : '',
    nextVersion,
    repoUrl,
  })
  if (composed.error !== undefined) {
    logger.fail(composed.error)
    process.exitCode = 1
    return
  }
  const { baseChangelog, promoted, section } = composed

  const tomlWrite = resolveCargoVersionWrite({
    manifestPath: pkg.manifestPath,
    nextVersion,
    rootPath,
  })
  if (tomlWrite.error !== undefined) {
    logger.fail(tomlWrite.error)
    process.exitCode = 1
    return
  }

  logger.log(
    `${pkg.name}: ${pkg.version} → ${nextVersion} (${level}` +
      `${releaseAs ? ' — forced via --release-as' : ''}; ` +
      `${promoted ? 'from [Unreleased]' : `${commits.length} commit(s) since ${describeAnchor(anchor)}`})`,
  )
  logger.log('')
  logger.log(section)
  logger.log('')

  writeThroughMirrorLock(tomlWrite.path, tomlWrite.content)
  writeThroughMirrorLock(
    changelogPath,
    insertChangelogVersionSection(baseChangelog, section),
  )
  return await commitCargoBumpOnReleaseBranch({ nextVersion })
}
