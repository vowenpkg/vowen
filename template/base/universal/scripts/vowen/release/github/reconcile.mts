import crypto from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { strictDeleteSync } from '../../fs/strict.mts'
import { documentHeadings } from '../../lib/markdown-ast.mts'
import { logger, rootPath, runCapture } from '../../registry/shared.mts'
import { resolveReleaseSubject } from '../subject.mts'
import { resolveNpmPublishContext } from '../../registry/npm/publish-context.mts'
import process from 'node:process'

const SHA_RE = /^[a-f\d]{40}$/iu

async function readGithubTagObject(
  repository: string,
  tagName: string,
): Promise<{ sha: string; type: string }> {
  let endpoint = `repos/${repository}/git/ref/tags/${encodeURIComponent(tagName)}`
  for (let depth = 0; depth < 8; depth += 1) {
    const result = await runCapture('gh', ['api', endpoint], rootPath)
    if (result.code !== 0) {
      throw new Error(`Could not resolve GitHub tag ${tagName} to a commit.`)
    }
    let value: unknown
    try {
      value = JSON.parse(result.stdout)
    } catch {
      throw new Error(`GitHub returned malformed tag data for ${tagName}.`)
    }
    const record = value as {
      object?: { sha?: unknown; type?: unknown } | undefined
    }
    const object = record?.object
    if (
      typeof object?.sha !== 'string' ||
      !SHA_RE.test(object.sha) ||
      typeof object.type !== 'string'
    ) {
      throw new Error(`GitHub returned an invalid tag object for ${tagName}.`)
    }
    if (object.type === 'commit') {
      return { sha: object.sha.toLowerCase(), type: object.type }
    }
    if (object.type !== 'tag') {
      throw new Error(`GitHub tag ${tagName} does not resolve to a commit.`)
    }
    endpoint = `repos/${repository}/git/tags/${object.sha}`
  }
  throw new Error(`GitHub tag ${tagName} has too many nested tag objects.`)
}

async function verifyReleaseTagSha(
  repository: string,
  tagName: string,
  expectedSha: string,
): Promise<void> {
  const remote = await readGithubTagObject(repository, tagName)
  const local = await runCapture(
    'git',
    ['rev-parse', '--verify', 'HEAD^{commit}'],
    rootPath,
  )
  const localSha = local.stdout.trim().toLowerCase()
  if (
    local.code !== 0 ||
    remote.sha !== expectedSha.toLowerCase() ||
    localSha !== expectedSha.toLowerCase()
  ) {
    throw new Error(
      `Release tag identity changed. Where: ${tagName}. Saw remote ${remote.sha} and checkout ${localSha}; wanted ${expectedSha}. Fix: check out the resolved tag commit and retry the release.`,
    )
  }
}

export function extractChangelogSection(
  version: string,
  options?: { root?: string | undefined } | undefined,
): string {
  const opts = { __proto__: null, ...options }
  const changelogPath = resolveReleaseSubject(
    opts.root ?? rootPath,
  ).changelogPath
  if (!existsSync(changelogPath)) {
    return `Release ${version}.`
  }
  const text = readFileSync(changelogPath, 'utf8')
  const lines = text.split(/\r?\n/)
  // Which lines are `## ` headings comes from the parsed GFM tree, never a
  // `startsWith('## ')` scan: a release body that quotes changelog markup in a
  // fenced block used to end at the fence, so the release notes were truncated.
  const headings = documentHeadings(text).filter(h => h.depth === 2)
  // Heading shapes seen across the keel: `1.2.3`, `[1.2.3]`, `v1.2.3`, each
  // optionally followed by a date. Read from the heading's TEXT, so a
  // link-style heading's URL can never be mistaken for the version.
  const at = headings.findIndex(h =>
    h.text.trim().replace(/^\[/, '').replace(/^v/, '').startsWith(version),
  )
  if (at === -1) {
    return `Release ${version}.`
  }
  const start = headings[at]!.line
  const end = headings[at + 1]?.line ?? lines.length
  const body = lines
    .slice(start + 1, end)
    .join('\n')
    .trim()
  return body || `Release ${version}.`
}

export function releaseIsDraft(output: string): boolean {
  try {
    const parsed = JSON.parse(output) as {
      isDraft?: unknown | undefined
    }
    return parsed?.isDraft === true
  } catch {
    return false
  }
}

export function releaseIsPublished(output: string, tagName: string): boolean {
  try {
    const parsed = JSON.parse(output) as {
      isDraft?: unknown | undefined
      tagName?: unknown | undefined
    }
    return parsed?.tagName === tagName && parsed.isDraft === false
  } catch {
    return false
  }
}

export interface GithubReleaseAsset {
  digest?: string | undefined
  name: string
  size?: number | undefined
}

export function parseReleaseAssets(
  output: string,
): GithubReleaseAsset[] | undefined {
  try {
    const parsed = JSON.parse(output) as { assets?: unknown | undefined }
    if (!Array.isArray(parsed.assets)) {
      return undefined
    }
    const assets: GithubReleaseAsset[] = []
    for (const value of parsed.assets) {
      if (!value || typeof value !== 'object') {
        return undefined
      }
      const asset = value as Record<string, unknown>
      if (typeof asset['name'] !== 'string' || !asset['name']) {
        return undefined
      }
      assets.push({
        name: asset['name'],
        ...(typeof asset['digest'] === 'string'
          ? { digest: asset['digest'] }
          : {}),
        ...(typeof asset['size'] === 'number' &&
        Number.isSafeInteger(asset['size'])
          ? { size: asset['size'] }
          : {}),
      })
    }
    return assets
  } catch {
    return undefined
  }
}

export function githubReleaseChannelArgs(tagName: string): string[] {
  return /^v?\d+\.\d+\.\d+-[0-9A-Za-z.-]+(?:\+[0-9A-Za-z.-]+)?$/u.test(tagName)
    ? ['--prerelease', '--latest=false']
    : []
}

async function cutImmutableRelease(config: {
  assets: readonly string[]
  cut: 'create' | 'resume'
  existingAssets?: readonly GithubReleaseAsset[] | undefined
  notesFile: string
  repository: string
  sourceSha: string
  tagName: string
  title: string
}): Promise<boolean> {
  const { assets, notesFile, repository, sourceSha, tagName, title } = config
  if (config.cut === 'create') {
    const create = await runCapture(
      'gh',
      [
        'release',
        'create',
        tagName,
        '--draft',
        ...githubReleaseChannelArgs(tagName),
        '--verify-tag',
        '--target',
        sourceSha,
        '--title',
        title,
        '--notes-file',
        notesFile,
      ],
      rootPath,
    )
    if (create.code !== 0) {
      logger.fail(`gh release create failed (${create.code})`)
      process.exitCode = 1
      return false
    }
  }
  const assetsToUpload =
    config.cut === 'resume'
      ? await resolveAssetsToUpload(tagName, assets, config.existingAssets)
      : [...assets]
  if (!assetsToUpload) {
    logger.fail(
      `Cannot safely resume GitHub release ${tagName}: an existing asset is unverifiable or has different bytes.`,
    )
    return false
  }
  if (assetsToUpload.length) {
    const upload = await runCapture(
      'gh',
      ['release', 'upload', tagName, ...assetsToUpload],
      rootPath,
    )
    if (upload.code !== 0) {
      logger.fail(`gh release upload failed (${upload.code})`)
      process.exitCode = 1
      return false
    }
  }
  await verifyReleaseTagSha(repository, tagName, sourceSha)
  const undraft = await runCapture(
    'gh',
    [
      'release',
      'edit',
      tagName,
      '--draft=false',
      '--title',
      title,
      ...githubReleaseChannelArgs(tagName),
    ],
    rootPath,
  )
  if (undraft.code !== 0) {
    const readback = await runCapture(
      'gh',
      ['release', 'view', tagName, '--json', 'isDraft,tagName'],
      rootPath,
    )
    if (readback.code === 0 && releaseIsPublished(readback.stdout, tagName)) {
      logger.log(
        `Release ${tagName} is published; the undraft response was uncertain.`,
      )
      return true
    }
    logger.fail(`gh release edit --draft=false failed (${undraft.code})`)
    process.exitCode = 1
    return false
  }
  logger.success(`Release ${tagName} published from the CHANGELOG entry.`)
  return true
}

const MAX_RELEASE_ASSET_BYTES = 536_870_912

async function fileSha256(
  filePath: string,
  maxBytes = Number.MAX_SAFE_INTEGER,
): Promise<string | undefined> {
  try {
    const stat = statSync(filePath)
    if (stat.size > maxBytes) {
      return undefined
    }
    const hash = crypto.createHash('sha256')
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk)
    }
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

async function resolveAssetsToUpload(
  tagName: string,
  localAssets: readonly string[],
  existingAssets: readonly GithubReleaseAsset[] | undefined,
): Promise<string[] | undefined> {
  if (!existingAssets) {
    return undefined
  }
  const expectedNames = new Set(localAssets.map(asset => path.basename(asset)))
  if (expectedNames.size !== localAssets.length) {
    return undefined
  }
  if (existingAssets.some(asset => !expectedNames.has(asset.name))) {
    return undefined
  }
  const upload: string[] = []
  for (let i = 0, { length } = localAssets; i < length; i += 1) {
    const localPath = localAssets[i]!
    const name = path.basename(localPath)
    const matches = existingAssets.filter(asset => asset.name === name)
    if (matches.length === 0) {
      upload.push(localPath)
      continue
    }
    if (matches.length !== 1) {
      return undefined
    }
    if (!(await verifyExistingAsset(tagName, localPath, matches[0]!))) {
      return undefined
    }
  }
  return upload
}

async function verifyExistingAsset(
  tagName: string,
  localPath: string,
  asset: GithubReleaseAsset,
): Promise<boolean> {
  let localSize: number
  try {
    localSize = statSync(localPath).size
  } catch {
    return false
  }
  const localDigest = await fileSha256(localPath)
  if (!localDigest || (asset.size !== undefined && asset.size !== localSize)) {
    return false
  }
  if (asset.digest !== undefined) {
    const digest = /^sha256:(?<digest>[a-f\d]{64})$/iu.exec(asset.digest)
      ?.groups?.['digest']
    return digest?.toLowerCase() === localDigest
  }
  if (asset.size === undefined || asset.size > MAX_RELEASE_ASSET_BYTES) {
    return false
  }
  const directory = mkdtempSync(path.join(os.tmpdir(), 'release-asset-check-'))
  try {
    const download = await runCapture(
      'gh',
      [
        'release',
        'download',
        tagName,
        '--pattern',
        path.basename(localPath),
        '--dir',
        directory,
      ],
      rootPath,
    )
    const downloadedPath = path.join(directory, path.basename(localPath))
    return (
      download.code === 0 &&
      (await fileSha256(downloadedPath, MAX_RELEASE_ASSET_BYTES)) ===
        localDigest
    )
  } finally {
    strictDeleteSync(directory, { base: os.tmpdir() })
  }
}

function deleteChecksumAssets(assets: readonly string[]): void {
  for (let i = 0, { length } = assets; i < length; i += 1) {
    const asset = assets[i]!
    if (path.basename(asset) === 'checksums.txt') {
      strictDeleteSync(asset, { base: path.dirname(asset) })
    }
  }
}

export async function reconcileGithubRelease(config: {
  packageName: string
  version: string
  packAssets: () => Promise<string[]>
}): Promise<boolean> {
  const tagName = `v${config.version}`
  const repository = process.env['GITHUB_REPOSITORY']
  const sourceSha =
    process.env['RELEASE_REVISION'] ??
    process.env['GITHUB_SHA'] ??
    (
      await runCapture(
        'git',
        ['rev-parse', '--verify', 'HEAD^{commit}'],
        rootPath,
      )
    ).stdout.trim()
  if (!repository || !SHA_RE.test(sourceSha)) {
    throw new Error(
      'GitHub release identity is incomplete. Where: release workflow context. Saw a missing repository or source SHA; wanted the exact tag commit. Fix: set GITHUB_REPOSITORY and RELEASE_REVISION from the resolved release tag.',
    )
  }
  await verifyReleaseTagSha(repository, tagName, sourceSha)
  const view = await runCapture(
    'gh',
    ['release', 'view', tagName, '--json', 'isDraft,tagName,assets'],
    rootPath,
  )
  const draftExists = view.code === 0 && releaseIsDraft(view.stdout)
  const existingAssets = draftExists ? parseReleaseAssets(view.stdout) : []
  if (view.code === 0 && !draftExists) {
    logger.log(`Release ${tagName} already exists; leaving it untouched.`)
    return true
  }
  if (draftExists) {
    logger.warn(
      `Release ${tagName} exists as a DRAFT — an earlier cut stopped partway; ` +
        'finishing it (upload + undraft) rather than reporting it done.',
    )
  }

  const notesFile = path.join(os.tmpdir(), `release-notes-${config.version}.md`)
  writeFileSync(notesFile, extractChangelogSection(config.version))

  const assets = await config.packAssets()

  try {
    return await cutImmutableRelease({
      assets,
      cut: draftExists ? 'resume' : 'create',
      existingAssets,
      notesFile,
      repository,
      sourceSha,
      tagName,
      title: resolveNpmPublishContext({
        versionSource: { name: config.packageName },
      }).taskName,
    })
  } finally {
    deleteChecksumAssets(assets)
  }
}
