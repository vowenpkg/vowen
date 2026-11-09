import { readFileSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '../../../../../../scripts/vowen/process/child-process.mts'
import { isPlainObject } from '../../../../../../scripts/vowen/objects/plain-object.mts'

const STATE_DIR = '.cache/vowen/vowen'
// Immutable source revision: exactly one 40-character lowercase Git SHA.
const SHA_RE = /^[0-9a-f]{40}$/u
// OCI digests use a lowercase sha256 prefix and 64 hexadecimal characters.
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u
// Applied manifest hashes omit the OCI algorithm prefix.
const FILE_SHA_RE = /^[0-9a-f]{64}$/u

export interface CascadeHydrationSource {
  readonly revision: string
  readonly digest: string
}

export interface CascadeHydrationReceipt {
  readonly repoDir: string
  readonly ref: string
  readonly digest: string
  readonly appliedFileCount: number
}

export interface CascadeHydrationDependencies {
  readonly read?: ((file: string) => string) | undefined
  readonly run?:
    | ((repoDir: string) => { status: number; stderr: string })
    | undefined
}

function runMemberSync(repoDir: string): { status: number; stderr: string } {
  const result = spawnSync('pnpm', ['run', 'keel:update'], {
    cwd: repoDir,
    encoding: 'utf8',
  })
  return { status: result.status ?? 1, stderr: result.stderr ?? '' }
}

function invalidHydration(repoDir: string, saw: string): never {
  throw new Error(
    `Keel hydration failed. Where: ${repoDir}. Saw ${saw}; wanted the verified green pack and matching applied receipt. Fix: repair the member sync and retry the cascade.`,
  )
}

function verifySource(repoDir: string, source: CascadeHydrationSource): void {
  if (!SHA_RE.test(source.revision) || !DIGEST_RE.test(source.digest)) {
    invalidHydration(repoDir, 'invalid expected source identity')
  }
}

function readState(
  read: (file: string) => string,
  repoDir: string,
  name: string,
): string {
  try {
    return read(path.join(repoDir, STATE_DIR, name))
  } catch {
    invalidHydration(repoDir, `missing ${name}`)
  }
}

function parseState(
  read: (file: string) => string,
  repoDir: string,
  name: string,
): unknown {
  const raw = readState(read, repoDir, name)
  try {
    return JSON.parse(raw) as unknown
  } catch {
    invalidHydration(repoDir, `invalid ${name}`)
  }
}

function verifyOciReceipt(
  repoDir: string,
  receipt: unknown,
  source: CascadeHydrationSource,
  ref: string,
): void {
  if (!isPlainObject(receipt) || !isPlainObject(receipt['oci'])) {
    invalidHydration(repoDir, 'invalid ensure-current.json')
  }
  const oci = receipt['oci']
  const layers = oci['layerDigests']
  const validLayers =
    Array.isArray(layers) &&
    layers.length > 0 &&
    layers.every(digest => typeof digest === 'string' && DIGEST_RE.test(digest))
  if (
    receipt['ref'] !== ref ||
    typeof receipt['checkedAt'] !== 'number' ||
    !Number.isFinite(receipt['checkedAt']) ||
    oci['revision'] !== source.revision ||
    oci['manifestDigest'] !== source.digest ||
    typeof oci['configDigest'] !== 'string' ||
    !DIGEST_RE.test(oci['configDigest']) ||
    typeof oci['created'] !== 'string' ||
    !Number.isFinite(Date.parse(oci['created'])) ||
    !validLayers
  ) {
    invalidHydration(repoDir, 'mismatched or incomplete OCI provenance')
  }
}

function countAppliedFiles(
  read: (file: string) => string,
  repoDir: string,
): number {
  const files = readState(read, repoDir, 'applied-files')
    .split(/\r?\n/u)
    .filter(Boolean)
  const manifest = parseState(read, repoDir, 'applied-manifest.json')
  if (
    files.length === 0 ||
    new Set(files).size !== files.length ||
    !isPlainObject(manifest) ||
    Object.keys(manifest).length !== files.length ||
    !files.every(
      file =>
        typeof manifest[file] === 'string' && FILE_SHA_RE.test(manifest[file]),
    )
  ) {
    invalidHydration(repoDir, 'missing or inconsistent applied file records')
  }
  return files.length
}

export function readCascadeHydrationReceipt(
  repoDir: string,
  source: CascadeHydrationSource,
  read: (file: string) => string = file => readFileSync(file, 'utf8'),
): CascadeHydrationReceipt {
  verifySource(repoDir, source)
  const ref = source.revision
  if (readState(read, repoDir, 'bundle-applied').trim() !== ref) {
    invalidHydration(repoDir, 'a different applied pack ref')
  }
  const receipt = parseState(read, repoDir, 'ensure-current.json')
  verifyOciReceipt(repoDir, receipt, source, ref)
  const appliedFileCount = countAppliedFiles(read, repoDir)
  return { repoDir, ref, digest: source.digest, appliedFileCount }
}

export function hydrateCascadedMember(
  repoDir: string,
  source: CascadeHydrationSource,
  dependencies: CascadeHydrationDependencies = {},
): CascadeHydrationReceipt {
  verifySource(repoDir, source)
  const run = dependencies.run ?? runMemberSync
  const result = run(repoDir)
  if (result.status !== 0) {
    invalidHydration(
      repoDir,
      `keel:update exited ${result.status}: ${result.stderr.trim()}`,
    )
  }
  return readCascadeHydrationReceipt(repoDir, source, dependencies.read)
}
