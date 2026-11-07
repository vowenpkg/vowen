import crypto from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { gitSync } from '../git/exec.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const MANIFEST_VERSION = 1
const MANIFEST_NAME = 'manifest.json'

export interface CoverageBuildArtifactEntry {
  readonly path: string
  readonly sha256: string
  readonly size: number
  readonly mode: number
}

export interface CoverageBuildArtifactManifest {
  readonly version: 1
  readonly sourceSha: string
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly node: string
  readonly runId?: string | undefined
  readonly runAttempt?: string | undefined
  readonly files: readonly CoverageBuildArtifactEntry[]
}

interface CoverageBuildConfig {
  build?: { coverageArtifacts?: unknown | undefined } | undefined
}

function sourceSha(root: string): string {
  const result = gitSync(['rev-parse', 'HEAD'], { cwd: root })
  const sha = String(result.stdout).trim()
  if (result.status !== 0 || !/^[a-f\d]{40}$/u.test(sha)) {
    throw new Error('Coverage build artifact source revision is unavailable.')
  }
  return sha
}

function requireWorkflowBinding(
  name: 'GITHUB_RUN_ID' | 'GITHUB_RUN_ATTEMPT',
): string {
  const value = getEnvValue(name)
  if (!value || !/^\d+$/u.test(value)) {
    throw new Error(
      `Coverage build artifact workflow binding is unavailable: ${name}.`,
    )
  }
  return value
}

function configuredRoots(root: string): string[] {
  const configPath = path.join(root, '.config/repo/keel.json')
  if (!existsSync(configPath)) {
    return []
  }
  const config = JSON.parse(
    readFileSync(configPath, 'utf8'),
  ) as CoverageBuildConfig
  const values = config.build?.coverageArtifacts
  if (values === undefined) {
    return []
  }
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.some(value => typeof value !== 'string')
  ) {
    throw new Error(
      'Coverage build artifact paths must be a non-empty string array.',
    )
  }
  return values.map(value => validateRelativePath(value))
}

function configuredPaths(root: string): string[] {
  return configuredRoots(root).flatMap(relative => expandPath(root, relative))
}

function expandPath(root: string, relative: string): string[] {
  assertNoSymlinkAncestors(root, relative)
  const absolute = path.join(root, relative)
  const stat = lstatSync(absolute, { throwIfNoEntry: false })
  if (!stat) {
    throw new Error(`Coverage build artifact is missing: ${relative}.`)
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Coverage build artifact contains a symlink: ${relative}.`)
  }
  if (stat.isFile()) {
    return [relative]
  }
  if (!stat.isDirectory()) {
    throw new Error(
      `Coverage build artifact root is not a file or directory: ${relative}.`,
    )
  }
  const files: string[] = []
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = path.posix.join(relative, entry.name)
    if (entry.isSymbolicLink()) {
      throw new Error(`Coverage build artifact contains a symlink: ${child}.`)
    }
    files.push(...expandPath(root, child))
  }
  return files
}

function validateRelativePath(value: string): string {
  if (
    !value ||
    path.isAbsolute(value) ||
    value.includes('\\') ||
    value.split('/').includes('..') ||
    value.split('/').includes('.git')
  ) {
    throw new Error(
      `Coverage build artifact path is unsafe: ${value || '<empty>'}.`,
    )
  }
  return value
}

function isWithinConfiguredRoot(
  relative: string,
  roots: readonly string[],
): boolean {
  return roots.some(
    root => relative === root || relative.startsWith(`${root}/`),
  )
}

function assertNoSymlinkAncestors(root: string, relative: string): void {
  const rootStat = lstatSync(root, { throwIfNoEntry: false })
  if (rootStat?.isSymbolicLink()) {
    throw new Error(`Coverage build artifact root contains a symlink: ${root}.`)
  }
  const parts = normalizePath(relative).split('/')
  let current = root
  for (let index = 0, length = parts.length - 1; index < length; index++) {
    const part = parts[index]!
    current = path.join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) {
      throw new Error(
        `Coverage build artifact path contains a symlink: ${relative}.`,
      )
    }
  }
}

function fileEntry(root: string, relative: string): CoverageBuildArtifactEntry {
  const absolute = path.join(root, relative)
  const stat = lstatSync(absolute, { throwIfNoEntry: false })
  if (!stat?.isFile()) {
    throw new Error(
      `Coverage build artifact is not a regular file: ${relative}.`,
    )
  }
  const bytes = readFileSync(absolute)
  return {
    path: relative,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength,
    mode: stat.mode & 0o7777,
  }
}

function validateManifestEntry(entry: CoverageBuildArtifactEntry): void {
  if (
    !entry ||
    typeof entry.path !== 'string' ||
    typeof entry.sha256 !== 'string' ||
    !/^[a-f\d]{64}$/u.test(entry.sha256) ||
    !Number.isSafeInteger(entry.size) ||
    entry.size < 0 ||
    !Number.isSafeInteger(entry.mode) ||
    entry.mode < 0 ||
    entry.mode > 0o7777
  ) {
    throw new Error(
      'Coverage build artifact manifest contains an invalid file entry.',
    )
  }
  validateRelativePath(entry.path)
}

function readManifest(root: string): CoverageBuildArtifactManifest {
  const manifestPath = path.join(root, MANIFEST_NAME)
  const parsed = JSON.parse(
    readFileSync(manifestPath, 'utf8'),
  ) as Partial<CoverageBuildArtifactManifest>
  if (
    parsed.version !== MANIFEST_VERSION ||
    typeof parsed.sourceSha !== 'string' ||
    !/^[a-f\d]{40}$/u.test(parsed.sourceSha) ||
    typeof parsed.platform !== 'string' ||
    typeof parsed.arch !== 'string' ||
    typeof parsed.node !== 'string' ||
    !Array.isArray(parsed.files) ||
    parsed.files.length === 0
  ) {
    throw new Error('Coverage build artifact manifest is malformed.')
  }
  if (
    (parsed.runId === undefined) !== (parsed.runAttempt === undefined) ||
    (parsed.runId !== undefined &&
      (!/^\d+$/u.test(parsed.runId) || !/^\d+$/u.test(parsed.runAttempt!)))
  ) {
    throw new Error('Coverage build artifact workflow binding is malformed.')
  }
  for (const entry of parsed.files) {
    validateManifestEntry(entry)
  }
  return parsed as CoverageBuildArtifactManifest
}

export function createCoverageBuildArtifact(
  root: string,
  output: string,
): boolean {
  const paths = configuredPaths(root)
  if (paths.length === 0) {
    return false
  }
  const destination = path.resolve(output)
  mkdirSync(destination, { recursive: true })
  const files = paths.map(relative => fileEntry(root, relative))
  if (new Set(files.map(file => file.path)).size !== files.length) {
    throw new Error('Coverage build artifact paths overlap.')
  }
  for (let i = 0, { length } = files; i < length; i += 1) {
    const entry = files[i]!
    const target = path.join(destination, entry.path)
    mkdirSync(path.dirname(target), { recursive: true })
    cpSync(path.join(root, entry.path), target, { errorOnExist: true })
  }
  const manifest: CoverageBuildArtifactManifest = {
    version: MANIFEST_VERSION,
    sourceSha: sourceSha(root),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    runId: requireWorkflowBinding('GITHUB_RUN_ID'),
    runAttempt: requireWorkflowBinding('GITHUB_RUN_ATTEMPT'),
    files,
  }
  writeFileSync(
    path.join(destination, MANIFEST_NAME),
    `${JSON.stringify(manifest)}\n`,
  )
  return true
}

export function restoreCoverageBuildArtifact(
  root: string,
  artifact: string,
): boolean {
  const roots = configuredRoots(root)
  if (roots.length === 0) {
    return false
  }
  const source = sourceSha(root)
  const artifactRoot = path.resolve(artifact)
  const artifactPaths = roots.flatMap(relative =>
    expandPath(artifactRoot, relative),
  )
  if (new Set(artifactPaths).size !== artifactPaths.length) {
    throw new Error('Coverage build artifact paths overlap.')
  }
  const manifest = readManifest(artifactRoot)
  if (manifest.sourceSha !== source) {
    throw new Error('Coverage build artifact source revision mismatch.')
  }
  if (
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch
  ) {
    throw new Error('Coverage build artifact platform mismatch.')
  }
  validateManifestInventory(manifest, artifactPaths, roots)
  validateRuntimeBinding(manifest)
  const verified: Array<{
    entry: CoverageBuildArtifactEntry
    sourcePath: string
    target: string
  }> = []
  for (const entry of manifest.files) {
    verified.push(verifyArtifactFile(root, artifact, entry))
  }
  for (const { entry, sourcePath, target } of verified) {
    mkdirSync(path.dirname(target), { recursive: true })
    cpSync(sourcePath, target, { force: true, errorOnExist: false })
    chmodSync(target, entry.mode)
  }
  return true
}

function validateManifestInventory(
  manifest: CoverageBuildArtifactManifest,
  artifactPaths: string[],
  roots: string[],
): void {
  const expected = new Set(artifactPaths)
  const actual = new Set(manifest.files.map(entry => entry.path))
  if (
    expected.size !== artifactPaths.length ||
    manifest.files.length !== artifactPaths.length ||
    expected.size !== actual.size ||
    [...expected].some(entry => !actual.has(entry)) ||
    manifest.files.some(entry => !isWithinConfiguredRoot(entry.path, roots))
  ) {
    throw new Error(
      'Coverage build artifact inventory does not match member configuration.',
    )
  }
}

function validateRuntimeBinding(manifest: CoverageBuildArtifactManifest): void {
  if (
    manifest.runId !== getEnvValue('GITHUB_RUN_ID') ||
    manifest.runAttempt !== getEnvValue('GITHUB_RUN_ATTEMPT') ||
    manifest.node !== process.version
  ) {
    throw new Error('Coverage build artifact runtime binding mismatch.')
  }
}

function verifyArtifactFile(
  root: string,
  artifact: string,
  entry: CoverageBuildArtifactEntry,
): { entry: CoverageBuildArtifactEntry; sourcePath: string; target: string } {
  assertNoSymlinkAncestors(path.resolve(artifact), entry.path)
  const sourcePath = path.join(path.resolve(artifact), entry.path)
  const stat = lstatSync(sourcePath, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size !== entry.size) {
    throw new Error(
      `Coverage build artifact file is missing or changed: ${entry.path}.`,
    )
  }
  const digest = crypto
    .createHash('sha256')
    .update(readFileSync(sourcePath))
    .digest('hex')
  if (digest !== entry.sha256) {
    throw new Error(`Coverage build artifact hash mismatch: ${entry.path}.`)
  }
  const target = path.join(root, entry.path)
  assertNoSymlinkAncestors(root, entry.path)
  const tracked = gitSync(['ls-files', '--error-unmatch', '--', entry.path], {
    cwd: root,
  })
  if (tracked.status === 0) {
    throw new Error(
      `Coverage build artifact cannot overwrite a tracked file: ${entry.path}.`,
    )
  }
  if (tracked.status !== 1) {
    throw new Error(
      `Coverage build artifact tracked-file check failed: ${entry.path}.`,
    )
  }
  const existing = lstatSync(target, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) {
    throw new Error(
      `Coverage build artifact target is not a regular file: ${entry.path}.`,
    )
  }
  return { entry, sourcePath, target }
}
