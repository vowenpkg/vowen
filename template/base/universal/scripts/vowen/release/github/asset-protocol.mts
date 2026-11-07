import crypto from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { extractZipArchive } from '../../artifact/zip.mts'

export const GITHUB_RELEASE_ASSET_ARTIFACT = 'github-release-assets'
export const GITHUB_RELEASE_ASSET_MANIFEST = 'github-release-assets.json'
export const GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES = 536_870_912
export const GITHUB_RELEASE_ASSET_MAX_ENTRIES = 65
export const GITHUB_RELEASE_ASSET_MAX_ENTRY_BYTES = 268_435_456

export interface GithubReleaseAssetEntry {
  path: string
  sha256: string
  size: number
}

export interface GithubReleaseAssetManifest {
  schemaVersion: 1
  repository: string
  workflow: string
  tag: string
  revision: string
  runId: number
  runAttempt: number
  assets: GithubReleaseAssetEntry[]
}

export interface GithubReleaseAssetRun {
  id: number
  status: string
  conclusion: string | undefined
}

export interface GithubReleaseAssetMetadata {
  digest: string
  id: number
}

function githubReleaseAssetError(saw: string): never {
  throw new Error(
    `GitHub release asset verification failed. Where: ${GITHUB_RELEASE_ASSET_ARTIFACT}. Saw ${saw}; wanted one successful producer run and an exact manifest-bound artifact. Fix: inspect the configured asset workflow and rerun the release tag workflow.`,
  )
}

function releaseAssetRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function validReleaseAssetPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 240) {
    return false
  }
  const normalized = normalizePath(value)
  return (
    normalized === value &&
    !path.posix.isAbsolute(normalized) &&
    path.posix.basename(normalized) === normalized &&
    normalized !== GITHUB_RELEASE_ASSET_MANIFEST &&
    !normalized.split('/').includes('..') &&
    normalized.split('/').every(part => part !== '') &&
    !/[\r\n]/u.test(normalized)
  )
}

export function verifyGithubReleaseAssetRun(
  value: unknown,
  expected: { repository: string; sha: string; workflow: string },
): GithubReleaseAssetRun & { runAttempt: number } {
  const run = releaseAssetRecord(value)
  const repository = releaseAssetRecord(run['repository'])
  const headRepository = releaseAssetRecord(run['head_repository'])
  const runPath =
    typeof run['path'] === 'string' ? run['path'].split('@', 1)[0] : undefined
  const id = run['id']
  const status = run['status']
  const runAttempt = run['run_attempt']
  const invalid = [
    typeof id !== 'number',
    !Number.isSafeInteger(id),
    Number(id) <= 0,
    run['event'] !== 'push',
    runPath !== `.github/workflows/${expected.workflow}`,
    run['head_sha'] !== expected.sha,
    typeof status !== 'string',
    typeof runAttempt !== 'number',
    !Number.isSafeInteger(runAttempt),
    Number(runAttempt) <= 0,
    typeof repository['full_name'] !== 'string',
    String(repository['full_name']).toLowerCase() !==
      expected.repository.toLowerCase(),
    typeof headRepository['full_name'] !== 'string',
    String(headRepository['full_name']).toLowerCase() !==
      expected.repository.toLowerCase(),
  ].some(Boolean)
  if (invalid) {
    githubReleaseAssetError('a workflow run with mismatched identity')
  }
  if (
    typeof id !== 'number' ||
    typeof status !== 'string' ||
    typeof runAttempt !== 'number'
  ) {
    githubReleaseAssetError('a workflow run with invalid typed identity')
  }
  return {
    id,
    status,
    conclusion:
      typeof run['conclusion'] === 'string' ? run['conclusion'] : undefined,
    runAttempt,
  }
}

export function verifyGithubReleaseAssetMetadata(
  value: unknown,
  runId: number,
): GithubReleaseAssetMetadata {
  const artifact = releaseAssetRecord(value)
  const workflowRun = releaseAssetRecord(artifact['workflow_run'])
  const id = artifact['id']
  const size = artifact['size_in_bytes']
  const digest = artifact['digest']
  if (
    artifact['name'] !== GITHUB_RELEASE_ASSET_ARTIFACT ||
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    artifact['expired'] !== false ||
    workflowRun['id'] !== runId ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES ||
    typeof digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(String(digest))
  ) {
    githubReleaseAssetError('invalid artifact metadata')
  }
  if (typeof id !== 'number' || typeof digest !== 'string') {
    githubReleaseAssetError('invalid typed artifact metadata')
  }
  return { id, digest }
}

export function githubReleaseAssetArchiveTag(
  archive: Buffer,
  expected: {
    repository: string
    sha: string
    runId: number
    runAttempt: number
    workflow: string
  },
): string {
  const entries = extractZipArchive(archive, {
    maxArchiveBytes: GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
    maxEntries: GITHUB_RELEASE_ASSET_MAX_ENTRIES,
    maxEntryBytes: GITHUB_RELEASE_ASSET_MAX_ENTRY_BYTES,
    maxTotalBytes: GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
  })
  const rawManifest = entries.find(
    entry => normalizePath(entry.name) === GITHUB_RELEASE_ASSET_MANIFEST,
  )?.data
  if (rawManifest === undefined || rawManifest.length > 262_144) {
    githubReleaseAssetError('a missing or oversized manifest')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawManifest.toString('utf8')) as unknown
  } catch {
    githubReleaseAssetError('an unreadable manifest')
  }
  const tag = releaseAssetRecord(parsed)['tag']
  if (typeof tag !== 'string' || tag.length === 0 || /[\r\n]/u.test(tag)) {
    githubReleaseAssetError('an invalid manifest tag')
  }
  parseGithubReleaseAssetArchive(archive, { ...expected, tag })
  return tag
}

function verifyGithubReleaseAssetManifestIdentity(
  record: Record<string, unknown>,
  expected: {
    repository: string
    tag: string
    sha: string
    runId: number
    runAttempt: number
    workflow: string
  },
): unknown[] {
  const assets = record['assets']
  const invalid = [
    record['schemaVersion'] !== 1,
    record['repository'] !== expected.repository,
    record['workflow'] !== `.github/workflows/${expected.workflow}`,
    record['tag'] !== expected.tag,
    record['revision'] !== expected.sha,
    record['runId'] !== expected.runId,
    record['runAttempt'] !== expected.runAttempt,
    !Array.isArray(assets),
    Array.isArray(assets) && assets.length === 0,
    Array.isArray(assets) &&
      assets.length > GITHUB_RELEASE_ASSET_MAX_ENTRIES - 1,
  ].some(Boolean)
  if (invalid || !Array.isArray(assets)) {
    githubReleaseAssetError('a manifest with mismatched release identity')
  }
  return assets
}

function verifyGithubReleaseAssetEntry(
  value: unknown,
  files: ReadonlyMap<string, Buffer>,
  paths: Set<string>,
  basenames: Set<string>,
): GithubReleaseAssetEntry {
  const asset = releaseAssetRecord(value)
  const assetPath = asset['path']
  const size = asset['size']
  const sha256 = asset['sha256']
  const invalid = [
    !validReleaseAssetPath(assetPath),
    typeof size !== 'number',
    !Number.isSafeInteger(size),
    Number(size) < 0,
    Number(size) > GITHUB_RELEASE_ASSET_MAX_ENTRY_BYTES,
    typeof sha256 !== 'string',
    !/^[a-f0-9]{64}$/u.test(String(sha256)),
    typeof assetPath === 'string' && paths.has(assetPath),
    typeof assetPath === 'string' &&
      basenames.has(path.posix.basename(assetPath)),
  ].some(Boolean)
  if (invalid || typeof assetPath !== 'string' || typeof sha256 !== 'string') {
    githubReleaseAssetError('an invalid or duplicate asset declaration')
  }
  const data = files.get(assetPath)
  if (
    data === undefined ||
    data.length !== size ||
    crypto.createHash('sha256').update(data).digest('hex') !== sha256
  ) {
    githubReleaseAssetError(`bytes that do not match '${assetPath}'`)
  }
  paths.add(assetPath)
  basenames.add(path.posix.basename(assetPath))
  return { path: assetPath, size: Number(size), sha256 }
}

export function parseGithubReleaseAssetArchive(
  archive: Buffer,
  expected: {
    repository: string
    tag: string
    sha: string
    runId: number
    runAttempt: number
    workflow: string
  },
): { manifest: GithubReleaseAssetManifest; files: Map<string, Buffer> } {
  const entries = extractZipArchive(archive, {
    maxArchiveBytes: GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
    maxEntries: GITHUB_RELEASE_ASSET_MAX_ENTRIES,
    maxEntryBytes: GITHUB_RELEASE_ASSET_MAX_ENTRY_BYTES,
    maxTotalBytes: GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
  })
  const files = new Map(
    entries.map(entry => [normalizePath(entry.name), entry.data]),
  )
  if (files.size !== entries.length) {
    githubReleaseAssetError('duplicate archive paths')
  }
  const rawManifest = files.get(GITHUB_RELEASE_ASSET_MANIFEST)
  if (rawManifest === undefined || rawManifest.length > 262_144) {
    githubReleaseAssetError('a missing or oversized manifest')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawManifest.toString('utf8')) as unknown
  } catch {
    githubReleaseAssetError('an unreadable manifest')
  }
  const record = releaseAssetRecord(parsed)
  const assets = verifyGithubReleaseAssetManifestIdentity(record, expected)
  const manifestAssets: GithubReleaseAssetEntry[] = []
  const paths = new Set<string>()
  const basenames = new Set<string>()
  for (const value of assets) {
    manifestAssets.push(
      verifyGithubReleaseAssetEntry(value, files, paths, basenames),
    )
  }
  if (files.size !== manifestAssets.length + 1) {
    githubReleaseAssetError('archive files absent from the manifest')
  }
  return {
    manifest: {
      schemaVersion: 1,
      repository: expected.repository,
      workflow: `.github/workflows/${expected.workflow}`,
      tag: expected.tag,
      revision: expected.sha,
      runId: expected.runId,
      runAttempt: expected.runAttempt,
      assets: manifestAssets,
    },
    files,
  }
}

export function stageGithubReleaseAssets(config: {
  assets: readonly string[]
  destination: string
  repository: string
  workflow: string
  tag: string
  sha: string
  runId: number
  runAttempt: number
}): GithubReleaseAssetManifest {
  if (config.assets.length === 0) {
    githubReleaseAssetError('an empty producer asset list')
  }
  mkdirSync(config.destination, { recursive: true })
  const assets: GithubReleaseAssetEntry[] = []
  const basenames = new Set<string>()
  for (const sourcePath of config.assets) {
    const stats = statSync(sourcePath)
    const basename = path.basename(sourcePath)
    if (
      !stats.isFile() ||
      !validReleaseAssetPath(basename) ||
      basenames.has(basename)
    ) {
      githubReleaseAssetError(`an invalid producer path '${sourcePath}'`)
    }
    const data = readFileSync(sourcePath)
    const destination = path.join(config.destination, basename)
    writeFileSync(destination, data, { flag: 'wx', mode: stats.mode })
    assets.push({
      path: basename,
      size: data.length,
      sha256: crypto.createHash('sha256').update(data).digest('hex'),
    })
    basenames.add(basename)
  }
  const manifest: GithubReleaseAssetManifest = {
    schemaVersion: 1,
    repository: config.repository,
    workflow: config.workflow,
    tag: config.tag,
    revision: config.sha,
    runId: config.runId,
    runAttempt: config.runAttempt,
    assets,
  }
  writeFileSync(
    path.join(config.destination, GITHUB_RELEASE_ASSET_MANIFEST),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: 'wx' },
  )
  return manifest
}

export function writeGithubReleaseAssetFiles(config: {
  destination: string
  files: ReadonlyMap<string, Buffer>
  manifest: GithubReleaseAssetManifest
}): string[] {
  mkdirSync(config.destination, { recursive: true })
  const result: string[] = []
  for (const asset of config.manifest.assets) {
    const data = config.files.get(asset.path)
    if (data === undefined) {
      githubReleaseAssetError(`a missing verified file '${asset.path}'`)
    }
    const destination = path.join(config.destination, asset.path)
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, data, { flag: 'wx' })
    result.push(destination)
  }
  return result
}
