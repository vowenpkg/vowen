/**
 * @file Prepare the reserved release version and union generated and
 *   handwritten changelog notes.
 */

import {
  addBumpReleaseNotes,
  resolveBumpReleaseAdvice,
} from '../../bump/odai-release.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../../process/script-output.mts'

import {
  announcePlaceholderRelease,
  decidePlaceholderRelease,
} from '../../bump/placeholder-release.mts'
import { writeAndCommitBump } from './manifest-write.mts'
import { resolveBumpReentry } from './reentry.mts'
import {
  BUMP_USAGE,
  resolveBumpInvocation,
  unrecognizedFlagsMessage,
} from '../../bump/invocation.mts'
import {
  bumpSummaryLine,
  ensureReleaseSectionEntries,
  reclaimChangelogDrafts,
} from '../../bump/release-section.mts'
import { packageRepositoryUrl, resolveBumpSubject } from './subject.mts'
import {
  isPreparedBumpRelease,
  isUnpublishedTaggedBumpRelease,
  loadReleaseVersionPolicy,
  releaseVersionLevel,
  reservedBumpVersion,
  resolveBumpVersion,
  unpublishedChangelogReservation,
} from '../../bump/version-resolution.mts'
import { composeChangelogReleaseSection } from '../../changelog/compose.mts'
import { changelogVersionHint } from '../../changelog/commits.mts'
import type { ConventionalCommit } from '../../changelog/commits.mts'
import {
  changelogHeading,
  UNRELEASED_HEADING,
} from '../../changelog/compose.mts'
import {
  insertChangelogVersionSection,
  listChangelogVersionSections,
} from '../../changelog/sections.mts'
import { findBackupBranchesWithUnreleasedCommits } from '../../backup/branches/naming.mts'
import { changelogRepoUrl } from '../../changelog/links.mts'
import {
  deriveReleaseCommits as deriveAnchoredReleaseCommits,
  describeAnchor,
  findVersionFlipCommit as findAnchorVersionFlipCommit,
} from '../../lib/release-anchor.mts'
import { ensurePublishedReleaseHistory } from '../../lib/release-history.mts'
import { REPO_ROOT } from '../../paths.mts'
import {
  fetchLatestPublishedVersionChecked,
  fetchPreviousSameMajorNpmSource,
  fetchRegistryReleaseState,
} from '../../registry/npm/registry.mts'
import { resolveNpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import { runCapture } from '../../registry/shared.mts'

import type {
  BackupBranchGitExec,
  BackupBranchUnreleased,
} from '../../backup/branches/naming.mts'

import type {
  ReleaseDerivation,
  ReleaseLane,
} from '../../lib/release-anchor.mts'
import type { BumpVersionResolution } from '../../bump/version-resolution.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { runMain } from '../../process/main/run.mts'

const logger = getScriptLogger()
const rootPath = REPO_ROOT

function isLaterVersion(candidate: string, current: string): boolean {
  const parse = (version: string) => {
    const match =
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
        version,
      )
    if (!match) {
      return undefined
    }
    const core = [Number(match[1]), Number(match[2]), Number(match[3])]
    const pre = match[4]?.split('.') ?? []
    if (
      core.some(value => !Number.isSafeInteger(value)) ||
      pre.some(
        part =>
          /^\d+$/u.test(part) &&
          ((part.length > 1 && part.startsWith('0')) ||
            !Number.isSafeInteger(Number(part))),
      )
    ) {
      return undefined
    }
    return { core, pre }
  }
  const left = parse(candidate)
  const right = parse(current)
  if (!left || !right) {
    return false
  }
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) {
      return left.core[i]! > right.core[i]!
    }
  }
  if (left.pre.length === 0 || right.pre.length === 0) {
    return left.pre.length === 0 && right.pre.length > 0
  }
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const a = left.pre[i]
    const b = right.pre[i]
    if (a === undefined || b === undefined) {
      return b === undefined
    }
    if (a === b) {
      continue
    }
    const an = /^\d+$/u.test(a)
    const bn = /^\d+$/u.test(b)
    if (an && bn) return BigInt(a) > BigInt(b)
    if (an !== bn) return !an
    return a > b
  }
  return false
}

export function bumpReadmePath(
  layout: NpmWorkspaceLayout,
  root: string,
): string {
  return layout.subject?.readmePath ?? path.join(root, 'README.md')
}

/**
 * The npm binding of the shared anchor chain (lib/release-anchor.mts): the
 * version flip lives in the version-source manifest's root `version` (the
 * root package.json by default; a multi-package workspace passes its
 * version-source manifest path), the publish ledger is the npm packument
 * (`dist-tags.latest` + the `time` map). A missing `packageName` means the
 * registry has nothing to say — a genuine first release derives from the
 * manifest alone.
 */
export function npmReleaseLane(
  packageName: string | undefined,
  manifestPath = 'package.json',
): ReleaseLane {
  return {
    async fetchLatest() {
      if (!packageName) {
        return { __proto__: null, latest: undefined, reachable: true }
      }
      return await fetchLatestPublishedVersionChecked(packageName)
    },
    async fetchPublishedAt(version) {
      if (!packageName) {
        return undefined
      }
      const state = await fetchRegistryReleaseState(packageName)
      return state?.timeMap[version]
    },
    manifestPath,
    ...(packageName
      ? {
          prepareHistory: async (currentVersion: string, cwd: string) =>
            await ensurePublishedReleaseHistory({
              currentVersion,
              cwd,
              readSource: () =>
                fetchPreviousSameMajorNpmSource(packageName, currentVersion),
            }),
        }
      : {}),
    parseManifestVersion(text) {
      try {
        const parsed = JSON.parse(text) as { version?: string | undefined }
        return typeof parsed.version === 'string' ? parsed.version : undefined
      } catch {
        return undefined
      }
    },
  }
}

/**
 * The commit that FLIPPED the repo's VERSION-SOURCE manifest to `version` —
 * the npm binding of the shared flip probe. The manifest comes from
 * the workspace layout, not a hard-coded root `package.json`: a private
 * workspace root carries no version, so its releases flip the MAIN member's
 * manifest (decmpfs bumps `napi/decmpfs/package.json`) and a root-only probe
 * would never find the commit to tag.
 */
export async function findVersionFlipCommit(
  version: string,
  cwd: string = rootPath,
): Promise<string | undefined> {
  const layout = resolveNpmWorkspaceLayout(cwd)
  return await findAnchorVersionFlipCommit(
    npmReleaseLane(undefined, layout.versionSource.relManifestPath),
    version,
    cwd,
  )
}

/**
 * THE single npm-lane derivation code path for a release's commit set — used
 * by both the generator (`bump.mts` main) and the verifier
 * (`check/changelog-is-commit-derived.mts`), so the CHANGELOG a bump writes
 * and the CHANGELOG the drift check expects can never disagree: same base,
 * same anchor chain, same commit stream, same parser. Returns `undefined`
 * when a previous release exists but no anchor resolves, or when the registry
 * is unreachable, offline the released base cannot be confirmed — never
 * widen to an older tag.
 */
export async function deriveReleaseCommits(config: {
  cwd?: string | undefined
  manifestPath?: string | undefined
  manifestVersion: string
  reservedVersion?: string | undefined
  packageName?: string | undefined
}): Promise<ReleaseDerivation | undefined> {
  const {
    cwd = rootPath,
    manifestPath = 'package.json',
    manifestVersion,
    packageName,
  } = {
    __proto__: null,
    ...config,
  } as {
    cwd?: string | undefined
    manifestPath?: string | undefined
    manifestVersion: string
    packageName?: string | undefined
  }
  const lane = npmReleaseLane(packageName, manifestPath)
  const fetchLatest = lane.fetchLatest
  const landingVersion =
    changelogVersionHint(manifestVersion) ?? manifestVersion
  let publishedVersion: string | undefined
  lane.fetchLatest = async () => {
    const result = await fetchLatest()
    publishedVersion = result.reachable ? result.latest : undefined
    if (
      result.reachable &&
      config.reservedVersion &&
      config.reservedVersion !== landingVersion &&
      (!result.latest || isLaterVersion(config.reservedVersion, result.latest))
    ) {
      return {
        __proto__: null,
        latest: config.reservedVersion,
        reachable: true,
      }
    }
    return result
  }
  const derivation = await deriveAnchoredReleaseCommits({
    cwd,
    lane,
    manifestVersion,
  })
  if (!derivation || publishedVersion === undefined) {
    return derivation
  }
  return { ...derivation, publishedVersion }
}

async function canResumeUnpublishedTaggedRelease(config: {
  anchor: ReleaseDerivation['anchor']
  changelog: string
  commitCount: number
  manifestVersion: string
  packageName: string | undefined
  releaseAs: string | undefined
  writeOnly: boolean
}): Promise<boolean> {
  if (
    !config.packageName ||
    config.anchor.kind !== 'tag' ||
    config.anchor.version !== config.manifestVersion ||
    config.commitCount !== 0
  ) {
    return false
  }
  const state = await fetchRegistryReleaseState(config.packageName)
  const head = await runCapture('git', ['rev-parse', 'HEAD'], rootPath)
  const tag = await runCapture(
    'git',
    ['rev-parse', `${config.anchor.ref}^{commit}`],
    rootPath,
  )
  return isUnpublishedTaggedBumpRelease({
    anchorKind: config.anchor.kind,
    anchorVersion: config.anchor.version,
    changelog: config.changelog,
    commitCount: config.commitCount,
    headSha: head.code === 0 ? head.stdout.trim() : '',
    manifestVersion: config.manifestVersion,
    publishedTimeMap: state?.timeMap,
    releaseAs: config.releaseAs,
    tagSha: tag.code === 0 ? tag.stdout.trim() : '',
    writeOnly: config.writeOnly,
  })
}

type PreparedBumpResume =
  | { readonly kind: 'done' }
  | { readonly kind: 'fresh' }
  | { readonly kind: 'reservation'; readonly version: string }

async function resumePreparedBump(config: {
  derivation: ReleaseDerivation
  manifestVersion: string
  originalChangelog: string
  packageName: string | undefined
  releaseAs: string | undefined
  reservedVersion: string | undefined
  writeOnly: boolean
}): Promise<PreparedBumpResume> {
  const resumesTaggedRelease = await canResumeUnpublishedTaggedRelease({
    anchor: config.derivation.anchor,
    changelog: config.originalChangelog,
    commitCount: config.derivation.commits.length,
    manifestVersion: config.manifestVersion,
    packageName: config.packageName,
    releaseAs: config.releaseAs,
    writeOnly: config.writeOnly,
  })
  const preparedRelease = isPreparedBumpRelease({
    base: config.derivation.base,
    changelog: config.originalChangelog,
    manifestVersion: config.manifestVersion,
    releaseAs: config.releaseAs,
    writeOnly: config.writeOnly,
  })
  if (resumesTaggedRelease) {
    logger.success(
      `Bump already applied: releasing prepared version ${config.manifestVersion}.`,
    )
    return { kind: 'done' }
  }
  const reservation = unpublishedChangelogReservation({
    changelog: config.originalChangelog,
    manifestVersion: config.manifestVersion,
    publishedVersion: config.derivation.publishedVersion,
    releaseAs: config.releaseAs,
    reservedVersion: config.reservedVersion,
    writeOnly: config.writeOnly,
  })
  if (reservation) {
    return { kind: 'reservation', version: reservation }
  }
  if (preparedRelease) {
    logger.success(
      `Bump already applied: releasing prepared version ${config.manifestVersion}.`,
    )
    return { kind: 'done' }
  }
  return { kind: 'fresh' }
}

function resolveBumpLandingVersion(config: {
  anchorDescription: string
  assistedLevel: 'patch' | 'minor' | undefined
  base: string
  commits: readonly ConventionalCommit[]
  firstRelease: boolean
  manifestVersion: string
  nightlyVersion: string | undefined
  placeholderVersion: string | undefined
  publishedVersion: string | undefined
  releaseAs: string | undefined
  reservationVersion: string | undefined
}): BumpVersionResolution {
  if (config.reservationVersion) {
    return {
      kind: 'resolved',
      level: releaseVersionLevel(
        config.publishedVersion ?? config.base,
        config.reservationVersion,
      ),
      levelLabel: 'reserved',
      logLines: [
        `Recomposing unpublished reserved version ${config.reservationVersion}.`,
      ],
      nextVersion: config.reservationVersion,
    }
  }
  return resolveBumpVersion({
    assistedLevel: config.assistedLevel,
    anchorDescription: config.anchorDescription,
    base: config.base,
    firstRelease: config.firstRelease,
    commits: config.commits,
    manifestVersion: config.manifestVersion,
    nightlyVersion: config.nightlyVersion,
    placeholderVersion: config.placeholderVersion,
    releaseAs: config.releaseAs,
    versionPolicy: loadReleaseVersionPolicy(REPO_ROOT),
  })
}

// Commit types a release treats as invisible: they carry no user-facing
// change, so a release made only of these needs an operator-named entry.
const DERIVATION_INVISIBLE_TYPES = new Set(['chore', 'style', 'test'])

/**
 * The commits invisible to changelog derivation that still touch source:
 * typed chore/style/test yet carrying changes under `srcDir`. Breaking
 * commits are excluded — a `chore!:` lands in the derived section under
 * Changed, so it is not invisible. `touchedFiles` maps commit hash → the
 * files that commit touched. Pure over its inputs; the bump collects the
 * file lists from git and WARNS (never fails — a chore commit touching src/
 * is often genuinely internal).
 */
export function invisibleSrcCommits(
  commits: readonly ConventionalCommit[],
  touchedFiles: ReadonlyMap<string, readonly string[]>,
  srcDir = 'src',
): ConventionalCommit[] {
  const prefix = `${srcDir}/`
  const out: ConventionalCommit[] = []
  for (let i = 0, { length } = commits; i < length; i += 1) {
    const commit = commits[i]!
    if (!DERIVATION_INVISIBLE_TYPES.has(commit.type) || commit.breaking) {
      continue
    }
    const files = touchedFiles.get(commit.hash)
    if (files?.some(f => f.startsWith(prefix))) {
      out.push(commit)
    }
  }
  return out
}

/**
 * The files each of `hashes` touched, via `git diff-tree` per commit. Feeds
 * `invisibleSrcCommits`; a git failure yields an empty list for that hash
 * the warning is best-effort, never a release blocker.
 */
export async function collectTouchedFiles(
  hashes: readonly string[],
  cwd: string,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const hash of hashes) {
    // The candidate list is short.
    // eslint-disable-next-line no-await-in-loop -- serial per-commit git probe
    const r = await runCapture(
      'git',
      ['diff-tree', '--no-commit-id', '--name-only', '-r', hash],
      cwd,
    )
    out.set(
      hash,
      r.code === 0
        ? r.stdout
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean)
        : [],
    )
  }
  return out
}

/**
 * Warn — never fail — about chore/style/test commits that touch src/: they
 * are invisible to changelog derivation, so user-facing work committed under
 * them ships undocumented unless a hand-written `[Unreleased]` bullet covers
 * it. Prints to the log and, when the bump runs in CI, to the job summary
 * via GITHUB_STEP_SUMMARY.
 */
export function warnDerivationInvisibleCommits(
  invisible: readonly ConventionalCommit[],
  anchorLabel: string,
): void {
  if (invisible.length === 0) {
    return
  }
  const named = invisible.map(
    c =>
      `  ${c.hash.slice(0, 7)} ${c.type}${c.scope ? `(${c.scope})` : ''}: ${c.description}`,
  )
  const body =
    `${invisible.length} commit(s) since ${anchorLabel} touch src/ but are ` +
    `typed chore/style/test — invisible to changelog derivation. If they ` +
    `carry user-facing work, add bullets under "${UNRELEASED_HEADING}" in ` +
    `CHANGELOG.md or retype the commits:\n${named.join('\n')}`
  logger.warn(body)
  const summaryPath = process.env['GITHUB_STEP_SUMMARY']
  if (summaryPath) {
    try {
      appendFileSync(
        summaryPath,
        `### bump warning: derivation-invisible commits\n\n${body}\n`,
      )
    } catch (e) {
      logger.warn(`Could not append the CI job summary: ${e}`)
    }
  }
}

/**
 * Warn — loud, never fail — when a vowen backup / recovery branch carries
 * commits `baseRef` can't reach. A release derives its CHANGELOG from the
 * commits reachable from HEAD; work parked on a `backup-*` / `backup/*` branch
 * and never landed would ship SILENTLY OMITTED — the lose-work failure the
 * vowen guards against. Surfaces to the log and, in CI, the job summary via
 * GITHUB_STEP_SUMMARY. Never auto-merges: landing or discarding the backup is
 * the operator's call. The `git exec` is injected so the whole path is unit
 * testable without real branches. Runs pre-derive, before any file is written,
 * so `--dry-run` surfaces the same warning with no side effects.
 */
export async function warnBackupBranchesWithUnreleased(
  baseRef: string,
  exec: BackupBranchGitExec,
): Promise<void> {
  let found: BackupBranchUnreleased[]
  try {
    found = await findBackupBranchesWithUnreleasedCommits(baseRef, exec)
  } catch {
    // The scan is best-effort — a git failure never blocks the release.
    return
  }
  if (found.length === 0) {
    return
  }
  const detail = found
    .map(
      b =>
        `  ${b.branch} — ${b.commits.length} commit(s) not on ${baseRef}:\n` +
        b.commits.map(c => `      ${c}`).join('\n'),
    )
    .join('\n')
  const body =
    `${found.length} backup branch(es) carry commit(s) NOT reachable from ` +
    `${baseRef} — a release cut now would SILENTLY OMIT that parked work:\n` +
    `${detail}\n` +
    `  Fix: land the backup branch (merge / cherry-pick into ${baseRef}) or ` +
    `discard it before releasing — the bump never auto-merges backup work.`
  logger.warn(body)
  const summaryPath = process.env['GITHUB_STEP_SUMMARY']
  if (summaryPath) {
    try {
      appendFileSync(
        summaryPath,
        `### bump warning: backup branches with unreleased commits\n\n${body}\n`,
      )
    } catch (e) {
      logger.warn(`Could not append the CI job summary: ${e}`)
    }
  }
}

// Safety-net WARNING, never red: chore/style/test commits that touch src/ are
// invisible to derivation — if they carry user-facing work it needs a
// hand-written [Unreleased] bullet or a retype, else it ships undocumented
// (the sdk 4.0.2 incident shape).
async function reportDerivationInvisibleCommits(
  commits: readonly ConventionalCommit[],
  anchorDescription: string,
): Promise<void> {
  const candidates = commits.filter(
    c => DERIVATION_INVISIBLE_TYPES.has(c.type) && !c.breaking,
  )
  warnDerivationInvisibleCommits(
    invisibleSrcCommits(
      candidates,
      await collectTouchedFiles(
        candidates.map(c => c.hash),
        rootPath,
      ),
    ),
    anchorDescription,
  )
}

async function resolveBumpMainContext() {
  const invocation = resolveBumpInvocation(getScriptArgs())
  if (invocation.kind === 'usage') {
    logger.log(BUMP_USAGE)
    return undefined
  }
  if (invocation.kind === 'refuse') {
    logger.fail(unrecognizedFlagsMessage(invocation.unknownFlags))
    process.exitCode = 1
    return undefined
  }
  const { dryRun, emptyChangelogEntry, nightlyVersion, releaseAs, writeOnly } =
    invocation

  const subject = resolveBumpSubject(rootPath)
  if (subject.kind === 'refuse') {
    logger.fail(subject.message)
    process.exitCode = 1
    return undefined
  }
  const { layout, manifestVersion, packageJsonRaw: pkgRaw, pkg } = subject

  // PRE-DERIVE: surface any backup / recovery branch carrying commits HEAD
  // can't reach. The derivation below only sees commits reachable from HEAD, so
  // work parked on a `backup-*` / `backup/*` branch would be silently omitted
  // from the release. Loud warning, never a merge — the operator lands or
  // discards the backup. Runs before any write, so --dry-run surfaces it too.
  await warnBackupBranchesWithUnreleased('HEAD', args =>
    runCapture('git', args, rootPath),
  )

  // ONE derivation resolves the released base (registry latest + last tag,
  // NEVER the manifest — a pre-bumped package.json would otherwise skip a
  // version), the range anchor, and the commit set. The drift check
  // (changelog-is-commit-derived) re-runs this SAME function, so generation
  // and verification cannot diverge.
  const { changelogPath } = subject
  const originalChangelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, 'utf8')
    : '# Changelog\n'
  const reservedVersion = reservedBumpVersion({
    changelog: originalChangelog,
    manifestVersion,
    releaseAs,
    writeOnly,
  })
  const derivation = await deriveReleaseCommits({
    reservedVersion,
    manifestPath: subject.manifestPath,
    manifestVersion,
    packageName: pkg.name,
  })
  if (!derivation) {
    logger.fail(
      `Cannot anchor the changelog range: the registry is unreachable, or the previous ` +
        `release's v-tag / bump commit / publish time is missing.\n` +
        `  Fix: re-run online, or restore the previous release's tag ` +
        `(git tag v<version> <release-commit> && git push origin --tags).`,
    )
    process.exitCode = 1
    return undefined
  }
  const { anchor, base, commits } = derivation
  const anchorDescription = describeAnchor(anchor)
  await reportDerivationInvisibleCommits(commits, anchorDescription)
  return {
    __proto__: null,
    anchor,
    anchorDescription,
    base,
    changelogPath,
    commits,
    derivation,
    dryRun,
    emptyChangelogEntry,
    layout,
    manifestVersion,
    nightlyVersion,
    originalChangelog,
    pkg,
    pkgRaw,
    releaseAs,
    reservedVersion,
    writeOnly,
  }
}

export async function main(): Promise<void> {
  const context = await resolveBumpMainContext()
  if (!context) {
    return
  }
  const {
    anchor,
    anchorDescription,
    base,
    changelogPath,
    commits,
    derivation,
    dryRun,
    emptyChangelogEntry,
    layout,
    manifestVersion,
    nightlyVersion,
    originalChangelog,
    pkg,
    pkgRaw,
    releaseAs,
    reservedVersion,
    writeOnly,
  } = context
  const resume = await resumePreparedBump({
    derivation,
    manifestVersion,
    originalChangelog,
    packageName: pkg.name,
    releaseAs,
    reservedVersion,
    writeOnly,
  })
  if (resume.kind === 'done') {
    return
  }
  const reservationVersion =
    resume.kind === 'reservation' ? resume.version : undefined

  const placeholderRelease = decidePlaceholderRelease({
    changelogVersions: listChangelogVersionSections(originalChangelog),
    hasPriorRelease: anchor.kind !== 'first-release',
    manifestVersion,
    releaseAs,
  })
  announcePlaceholderRelease(placeholderRelease)

  const advice = await resolveBumpReleaseAdvice(commits, rootPath, {
    firstRelease: anchor.kind === 'first-release',
  })
  const resolution = resolveBumpLandingVersion({
    anchorDescription,
    assistedLevel: advice.level,
    base,
    commits,
    firstRelease: anchor.kind === 'first-release',
    manifestVersion,
    nightlyVersion,
    placeholderVersion: placeholderRelease.version,
    publishedVersion: derivation.publishedVersion,
    releaseAs,
    reservationVersion,
  })
  for (const line of resolution.logLines) {
    logger.log(line)
  }
  if (resolution.kind === 'refuse') {
    logger.fail(resolution.message)
    process.exitCode = 1
    return
  }
  const { level, levelLabel, nextVersion } = resolution
  const repoUrl = changelogRepoUrl(packageRepositoryUrl(pkg))
  // ISO date (YYYY-MM-DD). bump.mts is a normal node script (not a workflow
  // sandbox), so `new Date()` is available.
  const date = new Date().toISOString().slice(0, 10)
  // A dry-run previews the reclaimed text without touching the file.
  const existingChangelog = reclaimChangelogDrafts({
    base,
    changelog: originalChangelog,
    changelogPath,
    writeMode: dryRun ? 'preview' : 'write',
  })

  // The whole release chain bumps EXACTLY ONCE: a re-entry over an
  // already-written section never writes a duplicate.
  const reentry = await resolveBumpReentry({
    changelog: existingChangelog,
    layout,
    manifestVersion,
    nextVersion,
    packageJsonRaw: pkgRaw,
    recomposeExistingSection: reservationVersion !== undefined,
    rootPath,
    writeMode: dryRun ? 'preview' : writeOnly ? 'write-only' : 'commit',
  })
  if (reentry === 'done') {
    return
  }
  if (reentry === 'failed') {
    process.exitCode = 1
    return
  }
  const versionHeading = changelogHeading(nextVersion, date, repoUrl)

  // The release section is the UNION of both bullet sources: the
  // commit-derived bullets and the hand-written `## [Unreleased]` bullets —
  // squash-time accrual plus notes for work whose commits are typed invisible
  // to derivation. Preferring one source over the other dropped hand content
  // (the sdk 4.0.2 incident); composeChangelogReleaseSection merges them under their
  // matching headings, dedupes exact duplicates, and empties [Unreleased].
  const {
    baseChangelog,
    promotedUnreleased,
    section: composedSection,
  } = composeChangelogReleaseSection({
    changelog: existingChangelog,
    commits,
    date,
    repoUrl,
    version: nextVersion,
    versionHeading,
  })
  const sectioned = ensureReleaseSectionEntries({
    emptyChangelogEntry,
    nextVersion,
    section: addBumpReleaseNotes(composedSection, advice.notes),
  })
  if (sectioned.kind === 'refuse') {
    logger.fail(sectioned.message)
    process.exitCode = 1
    return
  }
  const { section } = sectioned

  logger.log(
    bumpSummaryLine({
      anchorDescription,
      commitCount: commits.length,
      currentVersion: manifestVersion,
      forcedByReleaseAs: Boolean(releaseAs),
      level,
      levelLabel,
      nextVersion,
      packageName: pkg.name,
      promotedUnreleased,
    }),
  )
  logger.log('')
  logger.log(section)
  logger.log('')

  if (dryRun) {
    logger.success(
      'Dry-run: no files written. Re-run without --dry-run to bump.',
    )
    return
  }

  const written = await writeAndCommitBump({
    changelogPath,
    changelogText: insertChangelogVersionSection(baseChangelog, section),
    commitMode: writeOnly ? 'write-only' : 'commit',
    layout,
    nextVersion,
    packageName: pkg.name,
    packageJsonRaw: pkgRaw,
    readmePath: bumpReadmePath(layout, rootPath),
    rootPath,
  })
  if (written === 'failed') {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'derive the next version from the conventional commits since the last release, write package.json + CHANGELOG.md, and commit the bump',
  help: BUMP_USAGE,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
