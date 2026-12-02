/**
 * @file The bump's file-writing tail, lifted out of `bump.mts` main(): put the
 *   landing version into every manifest the publish layout owns, then stage and
 *   commit the bump. Both the ordinary bump and the finalize-a-committed-hint
 *   re-entry arm write the same way, so they share one implementation and one
 *   failure vocabulary. Snapshot/restore, git unstaging, and SIGINT/SIGTERM
 *   trapping delegate to `./transaction-rollback.mts`.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../../process/script-output.mts'

import { inspectDirtyTree } from './dirty-tree.mts'
import { applyLockstepBump } from './lockstep-write.mts'
import {
  findTrackedLockfiles,
  refreshLockfilesWithByteDiff,
} from './lockfile.mts'
import { editManifestSpans } from './span-edit.mts'
import {
  captureFileSnapshots,
  restoreFileSnapshots,
  unstageRolledBackFiles,
  withBumpInterruptTrap,
} from './transaction-rollback.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import { runCapture } from '../../registry/shared.mts'

import type { DirtyTreePolicy } from './dirty-tree.mts'
import type { LockfileTarget } from './lockfile.mts'
import type { FileSnapshot } from './transaction-rollback.mts'
import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'

const logger = getScriptLogger()

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Byte-preserving root `version` update backed by the JSON span editor and
 * parse/deep-equal round-trip guard.
 */
export function replaceVersion(raw: string, nextVersion: string): string {
  return editManifestSpans('package.json', raw, [
    { path: ['version'], value: nextVersion },
  ])
}

/**
 * Normalize the Vowen badge URL to the package's versionless badge endpoint.
 */
export function replaceVowenBadgeUrl(raw: string, packageName: string): string {
  const name = escapeRegExp(packageName)
  const replacement = `https://socket.dev/api/badge/npm/package/${packageName}`
  const pattern = new RegExp(
    `https://socket\\.dev/api/badge/npm/package/${name}(?:/[^\\s)<>"']+)?`,
    'g',
  )
  return raw.replace(pattern, () => replacement)
}

/**
 * The manifests a bump wrote, or a failure `applyLockstepBump` already
 * reported — a half-applied lockstep bump never ships, so the caller only sets
 * the exit code.
 */
export type ManifestWriteOutcome =
  | { readonly kind: 'lockstep-failed' }
  | { readonly kind: 'written'; readonly manifests: readonly string[] }

export type ManifestWriteConfig = {
  readonly layout: NpmWorkspaceLayout
  readonly nextVersion: string
  readonly packageJsonRaw: string
  readonly rootPath: string
}

/**
 * Write `nextVersion` into the manifests the layout owns: a multi-package
 * workspace moves every publishable member in lockstep, a single-package repo
 * rewrites its publish subject manifest text in place.
 */
export async function writeBumpedManifests(
  config: ManifestWriteConfig,
): Promise<ManifestWriteOutcome> {
  const { layout, nextVersion, packageJsonRaw, rootPath } = config
  if (layout.kind === 'multi') {
    const written = await applyLockstepBump(layout, nextVersion)
    return written
      ? { kind: 'written', manifests: written }
      : { kind: 'lockstep-failed' }
  }
  const manifestPath = layout.versionSource.relManifestPath
  writeThroughMirrorLock(
    path.join(rootPath, manifestPath),
    replaceVersion(packageJsonRaw, nextVersion),
  )
  return { kind: 'written', manifests: [manifestPath] }
}

/**
 * A git failure carries the lines the caller reports, in emission order.
 */
export type CommitBumpOutcome =
  | { readonly messages: readonly string[]; readonly ok: false }
  | { readonly ok: true }

export type CommitBumpConfig = {
  readonly files: readonly string[]
  readonly nextVersion: string
  readonly rootPath: string
}

/**
 * Stage exactly the bumped files and commit them as the bump commit.
 */
export async function commitBumpedFiles(
  config: CommitBumpConfig,
): Promise<CommitBumpOutcome> {
  const { files, nextVersion, rootPath } = config
  const add = await runCapture('git', ['add', ...files], rootPath)
  if (add.code !== 0) {
    return { messages: ['git add failed.'], ok: false }
  }
  const commit = await runCapture(
    'git',
    ['commit', '-o', ...files, '-m', `chore: bump version to ${nextVersion}`],
    rootPath,
  )
  if (commit.code !== 0) {
    return { messages: ['git commit failed:', commit.stdout], ok: false }
  }
  return { ok: true }
}

/**
 * What the bump's write tail did, so the caller only sets an exit code.
 */
export type BumpWriteOutcome = 'committed' | 'failed' | 'written-only'

export type BumpWriteConfig = {
  readonly changelogPath: string
  readonly changelogText: string
  /**
   * `write-only` skips the commit for the provenance workflow's CI stage.
   */
  readonly commitMode: 'commit' | 'write-only'
  /**
   * Optional working-tree policy (`clean-required` vs `allow-unrelated-dirty`).
   */
  readonly dirtyTreePolicy?: DirtyTreePolicy | undefined
  readonly layout: NpmWorkspaceLayout
  readonly nextVersion: string
  readonly packageName?: string | undefined
  readonly packageJsonRaw: string
  readonly readmePath?: string | undefined
  readonly rootPath: string
}

function collectBumpCandidateFiles(
  config: BumpWriteConfig,
  trackedLocks: readonly LockfileTarget[],
): string[] {
  const { changelogPath, layout, readmePath, rootPath } = config
  const manifestFiles =
    layout.kind === 'multi'
      ? layout.packages.map(pkg => pkg.manifestPath)
      : [path.join(rootPath, layout.versionSource.relManifestPath)]
  const rootManifest =
    layout.kind === 'multi' &&
    layout.versionSource.relManifestPath === 'package.json'
      ? [path.join(rootPath, 'package.json')]
      : []
  return [
    ...manifestFiles,
    ...rootManifest,
    changelogPath,
    ...(readmePath ? [readmePath] : []),
    ...trackedLocks.map(lock => lock.file),
  ]
}

function updateReadmeBadgeIfPresent(
  readmePath: string | undefined,
  packageName: string | undefined,
): boolean {
  if (!packageName || !readmePath || !existsSync(readmePath)) {
    return false
  }
  const readme = readFileSync(readmePath, 'utf8')
  const updated = replaceVowenBadgeUrl(readme, packageName)
  if (updated === readme) {
    return false
  }
  writeThroughMirrorLock(readmePath, updated)
  return true
}

async function rollbackWithDiagnostics(config: {
  readonly reason?: string | undefined
  readonly rootPath: string
  readonly snapshots: ReadonlyMap<string, FileSnapshot>
  readonly stagedFiles: readonly string[]
}): Promise<void> {
  const problems = [
    ...restoreFileSnapshots(config.snapshots),
    ...(await unstageRolledBackFiles(
      config.rootPath,
      config.stagedFiles,
      (args, cwd) => runCapture('git', [...args], cwd),
    )),
  ]
  if (config.reason) {
    logger.fail(config.reason)
  }
  if (problems.length > 0) {
    logger.fail(
      ['The undo failed too:', ...problems.map(line => `  ${line}`)].join('\n'),
    )
  }
}

async function refreshTrackedLockfilesRelative(
  rootPath: string,
  trackedLocks: readonly LockfileTarget[],
  checkSignal: () => void,
): Promise<string[]> {
  if (trackedLocks.length === 0) {
    return []
  }
  const refreshed = await refreshLockfilesWithByteDiff(rootPath, trackedLocks, {
    onAfterBinary: checkSignal,
  })
  return refreshed.changedFiles.map(file => path.relative(rootPath, file))
}

/**
 * Write the bumped manifests and the composed CHANGELOG, refresh tracked
 * lockfiles (staging only byte-changed lockfiles), then commit them as one
 * bump commit unless the caller asked for the write alone. On any failure or
 * SIGINT/SIGTERM, restore every touched file to its pre-bump snapshot and
 * unstage any files added to the git index via shared rollback helpers.
 */
export async function writeAndCommitBump(
  config: BumpWriteConfig,
): Promise<BumpWriteOutcome> {
  const {
    changelogPath,
    changelogText,
    dirtyTreePolicy,
    layout,
    nextVersion,
    packageJsonRaw,
    rootPath,
  } = config

  let trackedLocks: LockfileTarget[] = []
  try {
    trackedLocks = await findTrackedLockfiles(rootPath, rootPath, message =>
      logger.warn(message),
    )
  } catch (error) {
    logger.fail(error instanceof Error ? error.message : String(error))
    return 'failed'
  }

  const candidateFiles = collectBumpCandidateFiles(config, trackedLocks)
  if (dirtyTreePolicy !== undefined) {
    const verdict = await inspectDirtyTree({
      top: rootPath,
      releaseFiles: candidateFiles,
      policy: dirtyTreePolicy,
    })
    if (verdict.kind !== 'clean') {
      logger.fail(verdict.message)
      return 'failed'
    }
  }

  const snapshots = captureFileSnapshots(candidateFiles)

  return await withBumpInterruptTrap(process, async trap => {
    let filesToCommit: string[] = []
    try {
      const write = await writeBumpedManifests({
        layout,
        nextVersion,
        packageJsonRaw,
        rootPath,
      })
      if (write.kind === 'lockstep-failed') {
        await rollbackWithDiagnostics({ rootPath, snapshots, stagedFiles: [] })
        return 'failed'
      }
      trap.checkSignal()

      const { manifests } = write
      writeThroughMirrorLock(changelogPath, changelogText)
      const readmeUpdated = updateReadmeBadgeIfPresent(
        config.readmePath,
        config.packageName,
      )
      trap.checkSignal()

      const changedLockfiles = await refreshTrackedLockfilesRelative(
        rootPath,
        trackedLocks,
        trap.checkSignal,
      )

      if (config.commitMode === 'write-only') {
        logger.success(
          `Wrote ${manifests.join(' + ')} + CHANGELOG.md for ` +
            `${nextVersion} (--write-only: no commit). The provenance workflow ` +
            `commits these via the GitHub API.`,
        )
        return 'written-only'
      }

      filesToCommit = [
        ...manifests,
        path.relative(rootPath, changelogPath),
        ...(readmeUpdated && config.readmePath
          ? [path.relative(rootPath, config.readmePath)]
          : []),
        ...changedLockfiles,
      ]
      const commit = await commitBumpedFiles({
        files: filesToCommit,
        nextVersion,
        rootPath,
      })
      if (!commit.ok) {
        await rollbackWithDiagnostics({
          rootPath,
          snapshots,
          stagedFiles: filesToCommit,
        })
        for (const message of commit.messages) {
          logger.fail(message)
        }
        return 'failed'
      }
      logger.success(
        `Bumped to ${nextVersion}. Push, then trigger the publish workflow ` +
          `(stage), then \`node .vowen/scripts/npm/publish/run-cli.mts --approve\` to promote.`,
      )
      return 'committed'
    } catch (error) {
      const failure = trap.resolveFailure(error)
      const detail =
        failure instanceof Error ? failure.message : String(failure)
      await rollbackWithDiagnostics({
        reason: `${detail}\nThe release was undone: no files, commits, or tags changed.`,
        rootPath,
        snapshots,
        stagedFiles: filesToCommit,
      })
      return 'failed'
    }
  })
}
