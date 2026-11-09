import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { replaceVersion, writeBumpedManifests } from './bump/manifest-write.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import {
  readManifest,
  resolveNpmWorkspaceLayout,
} from '../registry/npm/workspace.mts'
import { fetchRegistryReleaseStateChecked } from '../registry/npm/registry.mts'

import type { RegistryReleaseState } from '../registry/npm/registry.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

function parseVersion(version: string): ParsedVersion | undefined {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
      version,
    )
  if (!match) {
    return undefined
  }
  const prerelease = match[4]?.split('.') ?? []
  const core = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (
    core.some(value => !Number.isSafeInteger(value)) ||
    prerelease.some(
      part =>
        /^\d+$/u.test(part) &&
        ((part.length > 1 && part.startsWith('0')) ||
          !Number.isSafeInteger(Number(part))),
    )
  ) {
    return undefined
  }
  return {
    major: core[0]!,
    minor: core[1]!,
    patch: core[2]!,
    prerelease,
  }
}

function isValidVersion(version: string): boolean {
  return parseVersion(version) !== undefined
}

function gt(left: string, right: string): boolean {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) {
    return false
  }
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) {
      return a[key] > b[key]
    }
  }
  if (!a.prerelease.length || !b.prerelease.length) {
    return Boolean(b.prerelease.length && !a.prerelease.length)
  }
  for (
    let i = 0;
    i < Math.max(a.prerelease.length, b.prerelease.length);
    i += 1
  ) {
    const av = a.prerelease[i]
    const bv = b.prerelease[i]
    if (av === undefined || bv === undefined) {
      return bv === undefined
    }
    if (av === bv) {
      continue
    }
    const an = /^\d+$/u.test(av)
    const bn = /^\d+$/u.test(bv)
    if (an && bn) {
      return BigInt(av) > BigInt(bv)
    }
    if (an !== bn) {
      return !an
    }
    return av > bv
  }
  return false
}

export interface ReleaseHintConfig {
  dryRun?: boolean | undefined
  rootPath: string
  version: string
}

export interface ReleaseHintResult {
  changed: boolean
  dryRun: boolean
  manifests: string[]
  previousVersion: string
  version: string
}

function publishedHistoryHasNoNewerVersion(
  stableTarget: string,
  published: RegistryReleaseState,
): boolean {
  return [...Object.keys(published.timeMap), ...published.versions].every(
    publishedVersion =>
      !isValidVersion(publishedVersion) || !gt(publishedVersion, stableTarget),
  )
}

function publishedHintAdvances(
  stableTarget: string,
  version: string,
  published: RegistryReleaseState | undefined,
): boolean {
  if (published === undefined) {
    return false
  }
  if (published.latest !== undefined && !isValidVersion(published.latest)) {
    return false
  }
  if (
    published.latest === undefined &&
    (Object.keys(published.timeMap).length > 0 || published.versions.length > 0)
  ) {
    return false
  }
  return (
    (published.latest === undefined || gt(stableTarget, published.latest)) &&
    publishedHistoryHasNoNewerVersion(stableTarget, published) &&
    published.timeMap[stableTarget] === undefined &&
    !published.versions.includes(stableTarget) &&
    published.timeMap[version] === undefined &&
    !published.versions.includes(version)
  )
}

function isFirstReleaseCandidate(version: string, current: string): boolean {
  return (
    /^\d+\.\d+\.\d+-prerelease$/.test(version) &&
    isValidVersion(version) &&
    isValidVersion(current) &&
    gt(current, version.slice(0, -'-prerelease'.length))
  )
}

function resolveReleaseHintLayout(rootPath: string) {
  const layout = resolveNpmWorkspaceLayout(rootPath)
  if (
    layout.kind !== 'single' ||
    layout.subject?.redirected ||
    layout.versionSource.relManifestPath !== 'package.json'
  ) {
    throw new Error(
      'Unsupported release hint layout. Where: npm workspace. Wanted one root publishable manifest. Fix: use the workspace release preparation pipeline.',
    )
  }
  return layout
}

export function validateReleaseHint(
  version: string,
  current: string,
  options: { published?: RegistryReleaseState | undefined } = {},
): string {
  const { published } = options
  if (!/^\d+\.\d+\.\d+-prerelease$/.test(version) || !isValidVersion(version)) {
    throw new Error(
      'Invalid release hint. Where: --version. Wanted X.Y.Z-prerelease. Fix: pass the user-named target with the -prerelease suffix.',
    )
  }
  const stableTarget = version.slice(0, -'-prerelease'.length)
  if (!isValidVersion(current)) {
    throw new Error(
      `Publish hint does not advance the version. Where: package.json. Saw ${current}; wanted a later hint. Fix: choose a target above the current version.`,
    )
  }
  const advancesManifest =
    version === current || stableTarget === current || gt(version, current)
  if (
    !advancesManifest &&
    !publishedHintAdvances(stableTarget, version, published)
  ) {
    throw new Error(
      `Publish hint does not advance the version. Where: package.json. Saw ${current}; wanted a later hint. Fix: choose a target above the current version.`,
    )
  }
  return version
}

export async function writeReleaseHint(
  config: ReleaseHintConfig,
): Promise<ReleaseHintResult> {
  const cfg = { __proto__: null, ...config } as ReleaseHintConfig
  const { rootPath, dryRun = false, version: requestedVersion } = cfg
  const layout = resolveReleaseHintLayout(rootPath)
  const previousVersion = layout.versionSource.version
  const registryRead = isFirstReleaseCandidate(
    requestedVersion,
    previousVersion,
  )
    ? await fetchRegistryReleaseStateChecked(layout.versionSource.name)
    : undefined
  const published =
    registryRead?.reachable === true ? registryRead.state : undefined
  const version = validateReleaseHint(requestedVersion, previousVersion, {
    published,
  })
  const result: ReleaseHintResult = {
    changed: version !== previousVersion,
    dryRun,
    manifests: version === previousVersion ? [] : ['package.json'],
    previousVersion,
    version,
  }
  if (!result.changed || dryRun) {
    return result
  }
  const manifestPath = path.join(rootPath, 'package.json')
  const packageJsonRaw = readFileSync(manifestPath, 'utf8')
  const preview: unknown = JSON.parse(replaceVersion(packageJsonRaw, version))
  if (
    typeof preview !== 'object' ||
    preview === null ||
    !('version' in preview) ||
    preview.version !== version
  ) {
    throw new Error(
      'Cannot update the root version safely. Where: package.json. Wanted a root version field before nested version fields. Fix: normalize the manifest with the canonical package formatter.',
    )
  }
  await writeBumpedManifests({
    layout,
    nextVersion: version,
    packageJsonRaw,
    rootPath,
  })
  if (readManifest(manifestPath)?.version !== version) {
    throw new Error(
      'Publish hint verification failed. Where: package.json. Wanted the requested version after writing. Fix: inspect concurrent manifest edits and retry.',
    )
  }
  return result
}

export async function main(): Promise<ScriptResult> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      'dry-run': { type: 'boolean', default: false },
      version: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  })
  const result = await writeReleaseHint({
    rootPath: REPO_ROOT,
    dryRun: values['dry-run'],
    version: values.version ?? '',
  })
  getScriptLogger().info(
    `${result.dryRun ? 'Preview' : 'Publish hint'}: ${result.previousVersion} -> ${result.version}`,
  )
  return { exitCode: 0, data: result }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'records an explicit prerelease target in a single-package root manifest',
  help: `Usage: pnpm run release:hint --version X.Y.Z-prerelease [--dry-run] [--json]

Writes the user-named hint through the canonical manifest writer.
Preserves other manifest fields. Repeating the same hint makes no change.
For a target below the manifest, the npm publish history must prove it is unused and newer than the latest published version.
Supports a single root npm package; workspace and redirected layouts are refused.
Does not generate a changelog, commit, tag, install dependencies, or publish.
Commit the hint before running the release pipeline.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
