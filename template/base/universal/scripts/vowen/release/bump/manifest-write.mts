/**
 * @file The bump's file-writing tail, lifted out of `bump.mts` main(): put the
 *   landing version into every manifest the publish layout owns, then stage and
 *   commit the bump. Both the ordinary bump and the finalize-a-committed-hint
 *   re-entry arm write the same way, so they share one implementation and one
 *   failure vocabulary. Nothing here decides a version — the caller has already
 *   named it — and nothing here logs: outcomes come back as data so the caller
 *   keeps its own `logger.fail` + exit-code shape.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { getScriptLogger } from '../../process/script-output.mts'

import { applyLockstepBump } from './lockstep-write.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import { runCapture } from '../../registry/shared.mts'

import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'

const logger = getScriptLogger()

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function replaceVersion(raw: string, nextVersion: string): string {
  // Match the first "version": "<value>" field in package.json text.
  return raw.replace(
    /("version":\s*")[^"]+(")/,
    (_m, pre: string, post: string) => `${pre}${nextVersion}${post}`,
  )
}

/**
 * Normalize the Keel badge URL to the package's versionless badge endpoint.
 */
export function replaceKeelBadgeUrl(raw: string, packageName: string): string {
  const name = escapeRegExp(packageName)
  const pattern = new RegExp(
    `https://(?:badge\\.fleet\\.dev/npm/package|socket\\.dev/api/badge/npm/package)/${name}(?:/[^\\s)<>"']+)?`,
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
  readonly layout: NpmWorkspaceLayout
  readonly nextVersion: string
  readonly packageName?: string | undefined
  readonly packageJsonRaw: string
  readonly readmePath?: string | undefined
  readonly rootPath: string
}

/**
 * Write the bumped manifests and the composed CHANGELOG, then commit them as
 * one bump commit unless the caller asked for the write alone.
 */
export async function writeAndCommitBump(
  config: BumpWriteConfig,
): Promise<BumpWriteOutcome> {
  const {
    changelogPath,
    changelogText,
    layout,
    nextVersion,
    packageJsonRaw,
    rootPath,
  } = config
  const write = await writeBumpedManifests({
    layout,
    nextVersion,
    packageJsonRaw,
    rootPath,
  })
  if (write.kind === 'lockstep-failed') {
    return 'failed'
  }
  const { manifests } = write
  writeThroughMirrorLock(changelogPath, changelogText)
  let readmeUpdated = false
  if (
    config.packageName &&
    config.readmePath &&
    existsSync(config.readmePath)
  ) {
    const readme = readFileSync(config.readmePath, 'utf8')
    const updated = replaceKeelBadgeUrl(readme, config.packageName)
    if (updated !== readme) {
      writeThroughMirrorLock(config.readmePath, updated)
      readmeUpdated = true
    }
  }
  if (config.commitMode === 'write-only') {
    logger.success(
      `Wrote ${manifests.join(' + ')} + CHANGELOG.md for ` +
        `${nextVersion} (--write-only: no commit). The provenance workflow ` +
        `commits these via the GitHub API.`,
    )
    return 'written-only'
  }
  const commit = await commitBumpedFiles({
    files: [
      ...manifests,
      path.relative(rootPath, changelogPath),
      ...(readmeUpdated && config.readmePath
        ? [path.relative(rootPath, config.readmePath)]
        : []),
    ],
    nextVersion,
    rootPath,
  })
  if (!commit.ok) {
    for (const message of commit.messages) {
      logger.fail(message)
    }
    return 'failed'
  }
  logger.success(
    `Bumped to ${nextVersion}. Push, then trigger the publish workflow ` +
      `(stage), then \`node scripts/vowen/npm/publish/run-cli.mts --approve\` to promote.`,
  )
  return 'committed'
}
