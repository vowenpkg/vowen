import crypto from 'node:crypto'
import path from 'node:path'

import { isObject } from '@fleet/lib-stable/objects/predicates'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  inspectPackedTarball,
  readPackEntryBytes,
} from '../../../pack/inspect.mts'
import type { PackInspection } from '../../../pack/inspect.mts'
import { classifyPackStructure } from '../../../pack/structure.mts'
import {
  PACK_APP_TRIPLETS as NATIVE_TARGETS,
  PACK_APP_TRIPLETS_DARWIN as DARWIN_TARGETS,
} from '../../../util/pack-app-triplets.mts'

export const NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES = 1024 * 1024
export const NPM_ARTIFACT_DARWIN_BINARY_MAX_BYTES = 256 * 1024 * 1024

export interface NpmArtifactPackageExpectation {
  packageName: string
  packageVersion: string
}

export interface NpmArtifactPackageAdapters {
  inspect?: (tarballPath: string) => PackInspection | undefined
  read?: (
    tarballPath: string,
    rawPath: string,
    options?: { maxBytes?: number | undefined } | undefined,
  ) => Buffer | undefined
}

export interface InspectedNpmArtifactPackage {
  darwinBinaries: Record<'darwin-arm64' | 'darwin-x64', Buffer>
}

function isNpmArtifactSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{64}$/u.test(value)
}

function nativeBinaryPath(target: (typeof NATIVE_TARGETS)[number]): string {
  const executable = target.startsWith('win32-') ? '.exe' : ''
  return `package/dist/sea/socket-${target}${executable}`
}

function hasRegularNpmArtifactEntry(
  inspection: PackInspection,
  entryPath: string,
): boolean {
  return inspection.listing.some(
    entry => entry.rawPath === entryPath && entry.mode.startsWith('-'),
  )
}

function hasRegularNpmArtifactTargets(inspection: PackInspection): boolean {
  return NATIVE_TARGETS.every(target =>
    hasRegularNpmArtifactEntry(inspection, nativeBinaryPath(target)),
  )
}

function invalidNpmArtifactPackage(): never {
  throw new Error('Invalid npm artifact package.')
}

function isNpmArtifactRecord(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value)
}

function hasSafeNpmArtifactPaths(inspection: PackInspection): boolean {
  if (classifyPackStructure(inspection.listing).length > 0) {
    return false
  }
  const paths = new Map<string, string>()
  for (const entry of inspection.listing) {
    const normalized = normalizePath(entry.rawPath)
    const canonical = entry.mode.startsWith('d')
      ? normalized.replace(/\/+$/u, '')
      : normalized
    if (
      normalized !== entry.rawPath ||
      !normalized.startsWith('package/') ||
      /[\u0000-\u001f\u007f]/u.test(normalized) ||
      paths.has(canonical)
    ) {
      return false
    }
    paths.set(canonical, entry.mode)
  }
  return hasSafeNpmArtifactParents(paths)
}

function hasSafeNpmArtifactParents(
  paths: ReadonlyMap<string, string>,
): boolean {
  for (const entryPath of paths.keys()) {
    let parent = path.posix.dirname(entryPath)
    while (parent !== '.' && parent !== 'package') {
      const parentMode = paths.get(parent)
      if (parentMode !== undefined && !parentMode.startsWith('d')) {
        return false
      }
      parent = path.posix.dirname(parent)
    }
  }
  return true
}

function hasNativeTargetMatrix(
  value: unknown,
): value is Record<string, unknown> {
  if (!isNpmArtifactRecord(value)) {
    return false
  }
  const keys = Object.keys(value)
  return (
    keys.length === NATIVE_TARGETS.length &&
    NATIVE_TARGETS.every(target => Object.hasOwn(value, target)) &&
    keys.every(target =>
      NATIVE_TARGETS.includes(target as (typeof NATIVE_TARGETS)[number]),
    )
  )
}

function readPackageManifest(
  tarballPath: string,
  inspection: PackInspection,
  readEntry: typeof readPackEntryBytes,
): Record<string, unknown> {
  if (!hasRegularNpmArtifactEntry(inspection, 'package/package.json')) {
    return invalidNpmArtifactPackage()
  }
  const bytes = readEntry(tarballPath, 'package/package.json', {
    maxBytes: NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES,
  })
  if (!bytes || bytes.length > NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES) {
    return invalidNpmArtifactPackage()
  }
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    )
    return isNpmArtifactRecord(parsed) ? parsed : invalidNpmArtifactPackage()
  } catch {
    return invalidNpmArtifactPackage()
  }
}

function validateNativeManifest(
  tarballPath: string,
  inspection: PackInspection,
  expected: NpmArtifactPackageExpectation,
  readEntry: typeof readPackEntryBytes,
): Record<string, unknown> {
  if (
    !hasRegularNpmArtifactEntry(
      inspection,
      'package/dist/sea/manifest.generated.json',
    )
  ) {
    return invalidNpmArtifactPackage()
  }
  const manifestBytes = readEntry(
    tarballPath,
    'package/dist/sea/manifest.generated.json',
    { maxBytes: NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES },
  )
  if (
    !manifestBytes ||
    manifestBytes.length > NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES
  ) {
    return invalidNpmArtifactPackage()
  }
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes),
    )
    if (!isNpmArtifactRecord(parsed)) {
      return invalidNpmArtifactPackage()
    }
    const binaries = parsed['binaries']
    if (
      parsed['mode'] !== 'production' ||
      parsed['packageName'] !== expected.packageName ||
      parsed['packageVersion'] !== expected.packageVersion ||
      !hasNativeTargetMatrix(binaries) ||
      !NATIVE_TARGETS.every(target => isNpmArtifactSha256(binaries[target])) ||
      !hasRegularNpmArtifactTargets(inspection)
    ) {
      return invalidNpmArtifactPackage()
    }
    return binaries
  } catch {
    return invalidNpmArtifactPackage()
  }
}

function readDarwinBinaries(
  tarballPath: string,
  binaries: Record<string, unknown>,
  readEntry: typeof readPackEntryBytes,
): Record<'darwin-arm64' | 'darwin-x64', Buffer> {
  const output = {} as Record<'darwin-arm64' | 'darwin-x64', Buffer>
  for (const target of DARWIN_TARGETS) {
    const entryPath = nativeBinaryPath(target)
    const bytes = readEntry(tarballPath, entryPath, {
      maxBytes: NPM_ARTIFACT_DARWIN_BINARY_MAX_BYTES,
    })
    if (
      !bytes ||
      bytes.length > NPM_ARTIFACT_DARWIN_BINARY_MAX_BYTES ||
      typeof binaries[target] !== 'string' ||
      crypto.createHash('sha256').update(bytes).digest('hex') !==
        binaries[target]
    ) {
      return invalidNpmArtifactPackage()
    }
    output[target] = bytes
  }
  return output
}

export function inspectNpmArtifactPackage(
  tarballPath: string,
  expected: NpmArtifactPackageExpectation,
  options?: NpmArtifactPackageAdapters | undefined,
): InspectedNpmArtifactPackage {
  const opts = { __proto__: null, ...options } as typeof options
  const inspect = opts?.inspect ?? inspectPackedTarball
  const readEntry = opts?.read ?? readPackEntryBytes
  const inspection = inspect(tarballPath)
  if (!inspection || !hasSafeNpmArtifactPaths(inspection)) {
    return invalidNpmArtifactPackage()
  }
  const packageManifest = readPackageManifest(
    tarballPath,
    inspection,
    readEntry,
  )
  if (
    packageManifest['name'] !== expected.packageName ||
    packageManifest['version'] !== expected.packageVersion
  ) {
    return invalidNpmArtifactPackage()
  }
  const binaries = validateNativeManifest(
    tarballPath,
    inspection,
    expected,
    readEntry,
  )
  return {
    darwinBinaries: readDarwinBinaries(tarballPath, binaries, readEntry),
  }
}
