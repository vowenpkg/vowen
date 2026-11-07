/**
 * @file Pack-time manifest scrub — strip repo-only lifecycle scripts and
 *   unshipped dev-only source export targets from the manifest that packs.
 *   These targets can refer to files the package's `files` field excludes.
 *   Leaving those references in the packed manifest creates paths that the
 *   tarball does not carry. Same shape as the README pin in ../pin-readme.mts:
 *   rewrite the on-disk manifest around the pack, ALWAYS restore the original
 *   bytes (try/finally), and wrap EVERY pack of one release, stage, direct,
 *   approve-time verify re-pack, release-asset pack so the integrity gates
 *   keep comparing identical bytes. npm-only: cargo manifests have no
 *   lifecycle scripts.
 */

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import path from 'node:path'

import { findDanglingLifecycleScripts } from '../../registry/npm/lifecycle-scripts.mts'
import { withMirrorLockLiftedSync } from '../../fs/mirror-lock.mts'
import { withPackManifestLock } from './pack-manifest-lock.mts'
import { isSourceExportTargetIncluded } from './workspace-plan.mts'
import { isCoveredByFiles } from '../../pack/files.mts'
import { logger } from '../shared.mts'

import type { DanglingLifecycleScript } from '../../registry/npm/lifecycle-scripts.mts'

interface ManifestShape {
  exports?: unknown | undefined
  files?: string[] | undefined
  scripts?: Record<string, string> | undefined
}

interface SourcePruningConfig {
  files: string[] | undefined
  insideSourceCondition?: boolean | undefined
  subjectDir: string
}

async function prunePackManifest<T>(
  subjectDir: string,
  fn: () => Promise<T>,
): Promise<T> {
  const manifestPath = path.join(subjectDir, 'package.json')
  let original: string
  try {
    original = readFileSync(manifestPath, 'utf8')
  } catch {
    // No readable manifest — the pack itself will fail loud; nothing to prune.
    return await fn()
  }
  const manifest = JSON.parse(original) as ManifestShape
  const dangling = danglingLifecycleScriptsFor(manifest, subjectDir)
  const prunedSources = pruneUnshippedSourceConditions(manifest.exports, {
    files: manifest.files,
    subjectDir,
  })
  if (prunedSources.changed) {
    manifest.exports = prunedSources.value
  }
  if (dangling.length === 0 && prunedSources.removed.length === 0) {
    return await fn()
  }
  for (const d of dangling) {
    delete manifest.scripts?.[d.name]
    logger.warn(
      `[pack-manifest] stripping repo-only lifecycle script "${d.name}" ` +
        `(${d.command}) — not in the pack file set: ${d.missing.join(', ')}`,
    )
  }
  for (const target of prunedSources.removed) {
    logger.warn(
      `[pack-manifest] stripping unshipped "source" export target "${target}" — not in the pack file set`,
    )
  }
  writePackManifestAtomic(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  try {
    return await fn()
  } finally {
    writePackManifestAtomic(manifestPath, original)
  }
}

function pruneSourceArray(
  value: unknown[],
  config: SourcePruningConfig,
): { changed: boolean; removed: string[]; value: unknown } {
  const { insideSourceCondition = false } = config
  let changed = false
  const removed: string[] = []
  const next: unknown[] = []
  for (let i = 0, { length } = value; i < length; i += 1) {
    const entry = value[i]!
    const result = pruneUnshippedSourceConditions(entry, config)
    removed.push(...result.removed)
    changed ||= result.changed
    if (result.value !== undefined) {
      next.push(result.changed ? result.value : entry)
    }
  }
  return {
    changed,
    removed,
    value:
      changed && next.length === 0 && insideSourceCondition
        ? undefined
        : changed
          ? next
          : value,
  }
}

function pruneSourceObject(
  value: object,
  config: SourcePruningConfig,
): { changed: boolean; removed: string[]; value: unknown } {
  const { insideSourceCondition = false } = config
  let changed = false
  const removed: string[] = []
  const next: Record<string, unknown> = { ...value }
  for (const [key, entry] of Object.entries(value)) {
    const result = pruneUnshippedSourceConditions(entry, {
      ...config,
      insideSourceCondition: insideSourceCondition || key === 'source',
    })
    removed.push(...result.removed)
    if (result.changed && result.value === undefined && insideSourceCondition) {
      delete next[key]
      changed = true
      continue
    }
    if (result.changed && result.value === undefined && key === 'source') {
      delete next[key]
      changed = true
      continue
    }
    if (result.changed) {
      next[key] = result.value
      changed = true
    }
  }
  return {
    changed,
    removed,
    value:
      changed && Object.keys(next).length === 0 && insideSourceCondition
        ? undefined
        : changed
          ? next
          : value,
  }
}

function pruneSourceTarget(
  target: string,
  config: SourcePruningConfig,
): { changed: boolean; removed: string[]; value: unknown } {
  const { files, insideSourceCondition = false, subjectDir } = config
  if (!insideSourceCondition || !target.startsWith('./')) {
    return { changed: false, removed: [], value: target }
  }
  const wildcard = /[!*?{[]/.test(target)
  const missing =
    !wildcard && !existsSync(path.join(subjectDir, target.slice(2)))
  if (!isSourceExportTargetIncluded(target, files) || missing) {
    return { changed: true, removed: [target], value: undefined }
  }
  return { changed: false, removed: [], value: target }
}

function pruneUnshippedSourceConditions(
  value: unknown,
  config: SourcePruningConfig,
): { changed: boolean; removed: string[]; value: unknown } {
  if (typeof value === 'string') {
    return pruneSourceTarget(value, config)
  }
  if (Array.isArray(value)) {
    return pruneSourceArray(value, config)
  }
  if (value === null || typeof value !== 'object') {
    return { changed: false, removed: [], value }
  }
  return pruneSourceObject(value, config)
}

function writePackManifestAtomic(manifestPath: string, contents: string): void {
  const temporaryDirectory = mkdtempSync(
    path.join(path.dirname(manifestPath), '.pack-manifest-'),
  )
  const temporaryPath = path.join(temporaryDirectory, 'package.json')
  try {
    const mode = statSync(manifestPath).mode & 0o777
    writeFileSync(temporaryPath, contents, { flag: 'wx', mode })
    chmodSync(temporaryPath, mode)
    withMirrorLockLiftedSync(manifestPath, () =>
      renameSync(temporaryPath, manifestPath),
    )
  } finally {
    safeDeleteSync(temporaryDirectory, {
      allowedDirs: [path.dirname(manifestPath)],
    })
  }
}

/**
 * The lifecycle scripts of the manifest at `subjectDir` whose `node <path>`
 * targets will not be in the pack file set — the target file is missing on
 * disk, a dangling ref, or not covered by the `files` field (repo-only
 * scaffolding npm never packs). Exported for tests.
 */
export function danglingLifecycleScriptsFor(
  manifest: ManifestShape,
  subjectDir: string,
): DanglingLifecycleScript[] {
  return findDanglingLifecycleScripts(
    manifest.scripts,
    rel =>
      existsSync(path.join(subjectDir, rel)) &&
      isCoveredByFiles(rel, manifest.files),
  )
}

/**
 * Run `fn` with the publish subject's package.json temporarily rewritten to
 * drop lifecycle scripts and `source` export targets whose files are not in
 * the pack file set. Each strip is logged loud. The original manifest bytes
 * are ALWAYS restored (try/finally); a manifest with nothing to strip runs
 * `fn` untouched.
 * Returns `fn`'s result.
 */
export async function withPrunedPackManifest<T>(
  subjectDir: string,
  fn: () => Promise<T>,
): Promise<T> {
  return await withPackManifestLock(subjectDir, () =>
    prunePackManifest(subjectDir, fn),
  )
}
