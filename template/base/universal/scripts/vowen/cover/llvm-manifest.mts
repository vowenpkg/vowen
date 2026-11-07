import crypto from 'node:crypto'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export interface LlvmCoverageInput {
  path: string
  sha256: string
}
export interface LlvmCoverageManifest {
  version: 1
  toolchainVersion: string
  profileDirectory: string
  objects: LlvmCoverageInput[]
  sources: LlvmCoverageInput[]
}
function captureLlvmInputs(files: readonly string[]): LlvmCoverageInput[] {
  const inputs = files.map(file => ({
    __proto__: null,
    path: realpathSync(file),
    sha256: crypto
      .createHash('sha256')
      .update(readFileSync(file))
      .digest('hex'),
  }))
  if (
    !inputs.length ||
    new Set(inputs.map(input => input.path)).size !== inputs.length
  ) {
    throw new Error(
      'LLVM coverage preparation requires a nonempty, unique input inventory. Supply each production source and instrumented object once.',
    )
  }
  return inputs
}
export function createLlvmCoverageManifest(config: {
  toolchainVersion: string
  profileDirectory: string
  objects: readonly string[]
  sources: readonly string[]
}): LlvmCoverageManifest {
  const profileDirectory = realpathSync(config.profileDirectory)
  if (readdirSync(profileDirectory).length) {
    throw new Error(
      'LLVM coverage profile directory is not empty during preparation. Create a fresh directory before instrumented execution.',
    )
  }
  return {
    version: 1,
    toolchainVersion: config.toolchainVersion,
    profileDirectory,
    objects: captureLlvmInputs(config.objects),
    sources: captureLlvmInputs(config.sources),
  }
}
function validLlvmInputs(value: unknown): value is LlvmCoverageInput[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      input =>
        isPlainObject(input) &&
        typeof input['path'] === 'string' &&
        path.isAbsolute(input['path']) &&
        typeof input['sha256'] === 'string' &&
        /^[a-f0-9]{64}$/.test(input['sha256']),
    )
  )
}
export function parseLlvmCoverageManifest(text: string): LlvmCoverageManifest {
  const value: unknown = JSON.parse(text)
  if (
    !isPlainObject(value) ||
    value['version'] !== 1 ||
    typeof value['toolchainVersion'] !== 'string' ||
    typeof value['profileDirectory'] !== 'string' ||
    !path.isAbsolute(value['profileDirectory']) ||
    !validLlvmInputs(value['objects']) ||
    !validLlvmInputs(value['sources'])
  ) {
    throw new Error(
      'LLVM coverage preparation manifest is invalid. Rebuild and record the input inventory before instrumented execution.',
    )
  }
  return {
    version: 1,
    toolchainVersion: value['toolchainVersion'],
    profileDirectory: value['profileDirectory'],
    objects: value['objects'],
    sources: value['sources'],
  }
}
export function verifyLlvmCoverageManifest(config: {
  manifest: LlvmCoverageManifest
  toolchainVersion: string
  objects: readonly string[]
  sources: readonly string[]
  profiles: readonly string[]
}): void {
  const { manifest } = config
  if (manifest.toolchainVersion !== config.toolchainVersion) {
    throw new Error(
      'LLVM coverage toolchain changed after preparation. Rebuild and rerun with the pinned toolchain.',
    )
  }
  for (const kind of ['objects', 'sources'] as const) {
    const current = captureLlvmInputs(config[kind])
    const prepared = new Map(
      manifest[kind].map(input => [input.path, input.sha256]),
    )
    if (
      prepared.size !== manifest[kind].length ||
      current.length !== prepared.size ||
      current.some(input => prepared.get(input.path) !== input.sha256)
    ) {
      throw new Error(
        `LLVM coverage ${kind} changed after preparation. Rebuild and rerun instrumented tests before exporting coverage.`,
      )
    }
  }
  for (const profile of config.profiles) {
    if (path.dirname(realpathSync(profile)) !== manifest.profileDirectory) {
      throw new Error(
        'LLVM coverage profile is outside the prepared directory. Export only profiles from this instrumented run.',
      )
    }
  }
}
