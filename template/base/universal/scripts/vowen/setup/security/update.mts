#!/usr/bin/env node
// Updates pinned security tools and their verified asset integrities.

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { getUpdateSoakDays } from '../../update/categories.mts'

import { isMainModule } from '../../../../scripts/vowen/process/is-main-module.mts'
import { runMain } from '../../../../scripts/vowen/process/main/run.mts'
import type { ScriptMeta } from '../../../../scripts/vowen/process/main/run.mts'
import {
  updateNpmRegistryTool,
  updatePypiRegistryTool,
} from './lib/update-registry.mts'
import { updateSfw } from './lib/update-sfw.mts'
import {
  DEDICATED_BRANCH_TOOLS,
  downloadAndSri,
  fetchChecksumManifest,
  formatSoakWindow,
  ghApiCommit,
  ghApiLatestRelease,
  isOlderThanSoakWindow,
  readConfig,
  retargetAssetName,
  SOAK_TIME_BYPASS,
  SOAK_WINDOW_MS,
  updateSoakWindowMs,
  versionFromTag,
  writeConfig,
} from './lib/update-shared.mts'

export {
  computeSha256,
  downloadAndHash,
  formatSoakWindow,
  ghApiLatestRelease,
  isOlderThanSoakWindow,
  readConfig,
  readSoakWindowMs,
  versionFromTag,
  writeConfig,
} from './lib/update-shared.mts'

import type {
  Config,
  GhRelease,
  PlatformEntry,
  PlatformKey,
  ToolConfig,
} from './lib/update-shared.mts'

const logger = getDefaultLogger()
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MS_PER_MINUTE = 60_000
const MS_PER_DAY = 86_400_000

function updateSoakBypass(
  toolConfig: ToolConfig,
  version: string,
  publishedAt: string,
): void {
  if (!SOAK_TIME_BYPASS || isOlderThanSoakWindow(publishedAt)) {
    delete toolConfig.soakBypass
    return
  }
  const published = publishedAt.slice(0, 10)
  const removable = new Date(
    new Date(`${published}T00:00:00Z`).getTime() + SOAK_WINDOW_MS,
  )
    .toISOString()
    .slice(0, 10)
  toolConfig.soakBypass = { published, removable, version }
}

function registryUpdatePolicy(toolName: string) {
  return {
    __proto__: null,
    soakSkipReason: (release: {
      latestVersion: string
      publishedAt: string
    }): string | undefined => soakSkipReason({ ...release, toolName }),
    updateSoakBypass,
  }
}

export function updateNpmTool(
  config: Config,
  toolName: string,
): Promise<UpdateResult> {
  return updateNpmRegistryTool(config, toolName, registryUpdatePolicy(toolName))
}

export function updatePypiWheelTool(
  config: Config,
  toolName: string,
): Promise<UpdateResult> {
  return updatePypiRegistryTool(
    config,
    toolName,
    registryUpdatePolicy(toolName),
  )
}

export async function updateSkillspector(
  config: Config,
): Promise<UpdateResult> {
  const toolConfig = config.tools['skillspector']
  if (!toolConfig) {
    return {
      tool: 'skillspector',
      skipped: true,
      updated: false,
      reason: 'not in config',
    }
  }
  try {
    const latest = await ghApiCommit('NVIDIA/SkillSpector', 'main')
    const latestVersion = latest.sha
    const publishedAt = latest.commit.committer.date
    if (latestVersion === toolConfig.version) {
      return {
        tool: 'skillspector',
        skipped: false,
        updated: false,
        reason: 'already current',
      }
    }
    const soakReason = soakSkipReason({
      latestVersion,
      publishedAt,
      toolName: 'skillspector',
    })
    if (soakReason) {
      return {
        tool: 'skillspector',
        skipped: true,
        updated: false,
        reason: soakReason,
      }
    }
    const projectDir = path.join(__dirname, 'skillspector')
    const pyprojectPath = path.join(projectDir, 'pyproject.toml')
    const lockPath = path.join(projectDir, 'uv.lock')
    const source = await fs.readFile(pyprojectPath, 'utf8')
    const originalLock = await fs.readFile(lockPath, 'utf8')
    const updated = source.replace(
      /(?<=skillspector = \{ git = "https:\/\/github\.com\/NVIDIA\/skillspector\.git", rev = ")[^"]+/u,
      () => latestVersion,
    )
    if (updated === source) {
      throw new Error('SkillSpector pyproject rev pin was not found')
    }
    await fs.writeFile(pyprojectPath, updated, 'utf8')
    try {
      await spawn('uv', ['lock', '--project', projectDir], { stdio: 'pipe' })
      await verifyUvLockSoak(projectDir)
    } catch (e) {
      await fs.writeFile(pyprojectPath, source, 'utf8')
      await fs.writeFile(lockPath, originalLock, 'utf8')
      throw e
    }
    const currentVersion = toolConfig.version
    toolConfig.version = latestVersion
    toolConfig.versionDate = publishedAt.slice(0, 10)
    updateSoakBypass(toolConfig, latestVersion, publishedAt)
    return {
      tool: 'skillspector',
      skipped: false,
      updated: true,
      reason: `${currentVersion} -> ${latestVersion}`,
    }
  } catch (e) {
    return {
      failed: true,
      tool: 'skillspector',
      skipped: true,
      updated: false,
      reason: `update error: ${errorMessage(e)}`,
    }
  }
}

export async function updateJactionlint(config: Config): Promise<UpdateResult> {
  const toolConfig = config.tools['jactionlint']
  if (!toolConfig) {
    return {
      tool: 'jactionlint',
      skipped: true,
      updated: false,
      reason: 'not in config',
    }
  }

  const previous = JSON.parse(JSON.stringify(toolConfig)) as ToolConfig
  const result = await updatePypiWheelTool(config, 'jactionlint')
  if (!result.updated) {
    return result
  }

  const projectDir = path.join(__dirname, 'jactionlint')
  const pyprojectPath = path.join(projectDir, 'pyproject.toml')
  const lockPath = path.join(projectDir, 'uv.lock')
  let originalPyproject: string | undefined
  let originalLock: string | undefined
  try {
    originalPyproject = await fs.readFile(pyprojectPath, 'utf8')
    originalLock = await fs.readFile(lockPath, 'utf8')
    const updated = originalPyproject.replace(
      /jactionlint==[^\s",\]]+/u,
      () => `jactionlint==${toolConfig.version}`,
    )
    if (updated === originalPyproject) {
      throw new Error('jactionlint pyproject pin was not found')
    }
    const soakConfigured = setUvPackageSoakCutoff(
      updated,
      'jactionlint',
      new Date(
        Date.now() - (SOAK_TIME_BYPASS ? 0 : updateSoakWindowMs('jactionlint')),
      ).toISOString(),
    )
    await fs.writeFile(pyprojectPath, soakConfigured, 'utf8')
    await spawn('uv', ['lock', '--project', projectDir], { stdio: 'pipe' })
    await verifyUvLockSoak(projectDir, SOAK_TIME_BYPASS ? ['jactionlint'] : [])
    return result
  } catch (e) {
    if (originalPyproject !== undefined) {
      await fs.writeFile(pyprojectPath, originalPyproject, 'utf8')
    }
    if (originalLock !== undefined) {
      await fs.writeFile(lockPath, originalLock, 'utf8')
    }
    Object.assign(toolConfig, previous)
    return {
      failed: true,
      tool: 'jactionlint',
      skipped: true,
      updated: false,
      reason: `locked project update failed: ${errorMessage(e)}`,
    }
  }
}

// ── Zizmor update ──

interface UpdateResult {
  failed?: boolean | undefined
  reason: string
  skipped: boolean
  tool: string
  updated: boolean
}

/**
 * Why a release inside the soak time is being skipped, or undefined when it
 * may be adopted.
 *
 * A release that has soaked long enough passes silently. One that has not is
 * skipped unless the operator set KEEL_SOAKTIME_BYPASS=1 (or
 * KEEL_SOAK_TIME_BYPASS / KEEL_SOAK_BYPASS) — the emergency-patch escape
 * hatch, e.g. a CVE in zizmor that lands a same-day fix.
 */
function soakSkipReason(config: {
  latestVersion: string
  publishedAt: string
  toolName: string
}): string | undefined {
  const { latestVersion, publishedAt, toolName } = config
  const soakWindowMs = updateSoakWindowMs(toolName)
  if (isOlderThanSoakWindow(publishedAt, soakWindowMs)) {
    return undefined
  }
  const ageDays = (
    (Date.now() - new Date(publishedAt).getTime()) /
    86_400_000
  ).toFixed(1)
  const soakLabel = formatSoakWindow(soakWindowMs / MS_PER_MINUTE)
  if (SOAK_TIME_BYPASS) {
    logger.log(
      `v${latestVersion} is only ${ageDays} days old; soak time is ${soakLabel}. SOAK_TIME_BYPASS set — accepting anyway.`,
    )
    return undefined
  }
  logger.log(
    `v${latestVersion} is only ${ageDays} days old; soak time is ${soakLabel}. Skipping (set KEEL_SOAKTIME_BYPASS=1 to override).`,
  )
  return `inside soak time (${ageDays} days old, need ${soakLabel})`
}

export function findUvLockSoakViolations(
  lockText: string,
  nowMs: number = Date.now(),
  bypassPackages: readonly string[] = [],
): string[] {
  const violations: string[] = []
  const parsed = parseToml(lockText) as unknown as {
    package?:
      | ReadonlyArray<{
          name?: string | undefined
          source?: { registry?: string | undefined } | undefined
          sdist?: { 'upload-time'?: string | undefined } | undefined
          wheels?:
            | ReadonlyArray<{ 'upload-time'?: string | undefined }>
            | undefined
        }>
      | undefined
  }
  const packages = parsed.package ?? []
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const entry = packages[i]!
    const name = entry.name
    if (!name || !entry.source?.registry) {
      continue
    }
    const artifacts = [
      ...(entry.sdist ? [entry.sdist] : []),
      ...(entry.wheels ?? []),
    ]
    const publishedTimes = artifacts
      .map(artifact => Date.parse(artifact['upload-time'] ?? ''))
      .filter(Number.isFinite)
    const soakDays = bypassPackages.includes(name) ? 0 : getUpdateSoakDays(name)
    const cutoff = nowMs - soakDays * MS_PER_DAY
    if (publishedTimes.length !== artifacts.length || artifacts.length === 0) {
      violations.push(`${name} has no registry upload-time in uv.lock`)
      continue
    }
    const newestArtifact = Math.max(...publishedTimes)
    if (newestArtifact > cutoff) {
      const ageDays = (nowMs - newestArtifact) / MS_PER_DAY
      violations.push(
        `${name} is ${ageDays.toFixed(2)} days old; its category requires ${soakDays} days`,
      )
    }
  }
  return violations
}

export function setUvPackageSoakCutoff(
  pyproject: string,
  packageName: string,
  cutoff: string,
): string {
  if (!Number.isFinite(Date.parse(cutoff))) {
    throw new Error(`Invalid uv package soak cutoff: ${cutoff}`)
  }
  const lines = pyproject.split(/\r?\n/u)
  const sectionStart = lines.findIndex(line => /^\[tool\.uv\]\s*$/.test(line))
  if (sectionStart < 0) {
    throw new Error('The uv project is missing its [tool.uv] section.')
  }
  let sectionEnd = lines.length
  for (let index = sectionStart + 1; index < lines.length; index += 1) {
    if (/^\[[^]]+\]\s*$/.test(lines[index]!)) {
      sectionEnd = index
      break
    }
  }
  const propertyIndex = lines.findIndex(
    (line, index) =>
      index > sectionStart &&
      index < sectionEnd &&
      /^exclude-newer-package\s*=/.test(line),
  )
  const values = new Map<string, string>()
  if (propertyIndex >= 0) {
    // Match one inline TOML table and allow a trailing TOML comment.
    const match = /^exclude-newer-package\s*=\s*\{([^}]*)\}\s*(?:#.*)?$/u.exec(
      lines[propertyIndex]!,
    )
    if (!match) {
      throw new Error(
        'The uv exclude-newer-package value is not an inline table.',
      )
    }
    // Read each `package = "RFC3339 timestamp"` value from that table.
    for (const entry of match[1]!.matchAll(/([\w-]+)\s*=\s*"([^"]+)"/gu)) {
      values.set(entry[1]!, entry[2]!)
    }
  }
  values.set(packageName, cutoff)
  const value = [...values]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([name, date]) => `${name} = "${date}"`)
    .join(', ')
  const property = `exclude-newer-package = { ${value} }`
  if (propertyIndex >= 0) {
    lines[propertyIndex] = property
  } else {
    const globalPropertyIndex = lines.findIndex(
      (line, index) =>
        index > sectionStart &&
        index < sectionEnd &&
        /^exclude-newer\s*=/.test(line),
    )
    if (globalPropertyIndex < 0) {
      throw new Error('The uv project is missing its exclude-newer setting.')
    }
    lines.splice(globalPropertyIndex + 1, 0, property)
  }
  return lines.join('\n')
}

async function verifyUvLockSoak(
  projectDir: string,
  bypassPackages: readonly string[] = [],
): Promise<void> {
  const lockText = await fs.readFile(path.join(projectDir, 'uv.lock'), 'utf8')
  const violations = findUvLockSoakViolations(
    lockText,
    Date.now(),
    bypassPackages,
  )
  if (violations.length > 0) {
    throw new Error(
      `uv lock contains packages inside their category soak windows: ${violations.join('; ')}`,
    )
  }
}

interface AssetIntegrityResult {
  // False when any platform's asset was missing from the release or could not
  // be downloaded — the version bump is then abandoned whole.
  allFound: boolean
  nextAssets: Record<string, string>
  nextIntegrity: Record<string, string>
}

/**
 * The asset name and integrity each platform moves to at `latestVersion`.
 *
 * A digest published by the release is adopted as-is; anything the manifest
 * does not name falls back to downloading the asset and hashing it.
 */
async function collectAssetIntegrity(config: {
  currentVersion: string
  latestVersion: string
  manifest: ReadonlyMap<string, string>
  platforms: Partial<Record<PlatformKey, PlatformEntry>>
  release: GhRelease
}): Promise<AssetIntegrityResult> {
  const { currentVersion, latestVersion, manifest, platforms, release } = config
  const nextAssets: Record<string, string> = {
    __proto__: null,
  } as unknown as Record<string, string>
  const nextIntegrity: Record<string, string> = {
    __proto__: null,
  } as unknown as Record<string, string>
  let allFound = true
  for (const { 0: platformKey, 1: entry } of Object.entries(platforms)) {
    if (!entry) {
      logger.warn(`  Platform configuration missing: ${platformKey}`)
      allFound = false
      continue
    }
    const assetName = retargetAssetName(
      entry.asset,
      currentVersion,
      latestVersion,
    )
    const asset = release.assets.find(a => a.name === assetName)
    if (!asset) {
      logger.warn(`  Asset not found in release: ${assetName}`)
      allFound = false
      continue
    }
    let integrity: string
    const published = manifest.get(assetName)
    if (published !== undefined) {
      logger.log(`  Adopting published integrity for ${assetName}...`)
      integrity = published
    } else {
      logger.log(`  Computing integrity for ${assetName}...`)
      try {
        integrity = await downloadAndSri(asset.browser_download_url)
      } catch (e) {
        logger.warn(`  Failed to download ${assetName}: ${errorMessage(e)}`)
        allFound = false
        continue
      }
    }
    nextAssets[platformKey] = assetName
    nextIntegrity[platformKey] = integrity
    if (entry.integrity === integrity) {
      logger.log(`  ${platformKey}: unchanged`)
    } else {
      logger.log(
        `  ${platformKey}: ${entry.integrity.slice(0, 20)}... -> ${integrity.slice(0, 20)}...`,
      )
    }
  }
  return { allFound, nextAssets, nextIntegrity }
}

// Update a third-party GitHub-release-based tool (zizmor, agentshield,
// any other release-checksum tool). Caller picks the tool name and the
// default repo (used when external-tools.json doesn't pin a different
// one). Soak time applies because these are third-party.
export async function updateGithubReleaseTool(
  config: Config,
  tool: string,
  defaultRepo: string,
): Promise<UpdateResult> {
  logger.log(`=== Checking ${tool} ===`)

  const toolConfig = config.tools[tool]
  if (!toolConfig) {
    return { tool, skipped: true, updated: false, reason: 'not in config' }
  }

  const repo = toolConfig.repository?.replace(/^[^:]+:/, '') ?? defaultRepo

  let release: GhRelease
  try {
    release = await ghApiLatestRelease(repo)
  } catch (e) {
    const msg = errorMessage(e)
    logger.warn(`Failed to fetch ${tool} releases: ${msg}`)
    return {
      failed: true,
      tool,
      skipped: true,
      updated: false,
      reason: `API error: ${msg}`,
    }
  }

  const latestVersion = versionFromTag(release.tag_name)
  const currentVersion = toolConfig.version

  logger.log(`Current: v${currentVersion}, Latest: v${latestVersion}`)

  if (latestVersion === currentVersion) {
    logger.log('Already current.')
    return { tool, skipped: false, updated: false, reason: 'already current' }
  }

  // Respect the soak time for third-party tools.
  const soakReason = soakSkipReason({
    latestVersion,
    publishedAt: release.published_at,
    toolName: tool,
  })
  if (soakReason) {
    return { tool, skipped: true, updated: false, reason: soakReason }
  }

  logger.log(`Updating to v${latestVersion}...`)

  const platforms = toolConfig.platforms ?? {}
  // One small text asset carries every digest in the release, so reading it
  // replaces downloading each binary just to hash it. Empty when the project
  // publishes none, and every asset then falls through to a download.
  const manifest = await fetchChecksumManifest(release)
  const { allFound, nextAssets, nextIntegrity } = await collectAssetIntegrity({
    currentVersion,
    latestVersion,
    manifest,
    platforms,
    release,
  })

  if (!allFound) {
    logger.warn('Some assets could not be verified. Skipping version bump.')
    return {
      failed: true,
      tool,
      skipped: true,
      updated: false,
      reason: 'incomplete asset integrity',
    }
  }

  // Update config. Version moves only after every platform verified, so a pin
  // never advertises a version whose integrity was never recomputed.
  toolConfig.version = latestVersion
  updateSoakBypass(toolConfig, latestVersion, release.published_at)
  for (const { 0: platformKey, 1: entry } of Object.entries(platforms)) {
    if (!entry) {
      throw new TypeError(
        `Invalid platform configuration at ${platformKey}: saw a missing entry; wanted asset and integrity fields. Fix external-tools.json.`,
      )
    }
    const assetName = nextAssets[platformKey]
    const integrity = nextIntegrity[platformKey]
    if (assetName && integrity) {
      entry.asset = assetName
      entry.integrity = integrity
    }
  }
  logger.log(`Updated ${tool}: ${currentVersion} -> ${latestVersion}`)

  return {
    tool,
    skipped: false,
    updated: true,
    reason: `${currentVersion} -> ${latestVersion}`,
  }
}

// Thin wrappers preserve the per-tool default-repo knowledge in one
// place. Callers from main() pass the same Config; the soak time
// still applies to both because they're both third-party.
export function updateZizmor(config: Config): Promise<UpdateResult> {
  return updateGithubReleaseTool(config, 'zizmor', 'zizmorcore/zizmor')
}

export function updateAgentshield(config: Config): Promise<UpdateResult> {
  return updateNpmTool(config, 'agentshield')
}

// ── SFW update ──

export { updateSfw, updateSfwTool } from './lib/update-sfw.mts'

// ── Main ──

export async function main(): Promise<void> {
  logger.log('Checking for security tool updates…')
  logger.log('')

  const config = readConfig()
  const allResults: UpdateResult[] = []

  // 1. Check zizmor, third-party, respects soak time.
  allResults.push(await updateZizmor(config))
  logger.log('')

  // 2. Check the npm-published AgentShield package.
  allResults.push(await updateAgentshield(config))
  logger.log('')

  allResults.push(await updateSkillspector(config))
  logger.log('')

  allResults.push(await updateJactionlint(config))
  logger.log('')

  // 3. Check sfw, keel-owned, soak time not enforced.
  const sfwResults = await updateSfw(config)
  allResults.push(...sfwResults)
  logger.log('')

  // 4. Every remaining GitHub-release tool, driven by the manifest rather than
  // a wrapper per tool. A tool was previously reachable only if someone wrote
  // it a branch, so seven pinned tools were never checked at all.
  for (const { 0: toolName, 1: toolConfig } of Object.entries(config.tools)) {
    if (
      toolConfig.origin !== 'gh-asset' ||
      DEDICATED_BRANCH_TOOLS.has(toolName) ||
      !toolConfig.repository
    ) {
      continue
    }
    const repo = toolConfig.repository.replace(/^[^:]+:/, '')
    logger.log('')
    logger.log(`=== Checking ${toolName} ===`)
    allResults.push(await updateGithubReleaseTool(config, toolName, repo))
  }
  for (const { 0: toolName, 1: toolConfig } of Object.entries(config.tools)) {
    if (toolConfig.origin !== 'npm' || toolName === 'agentshield') {
      continue
    }
    logger.log('')
    allResults.push(await updateNpmTool(config, toolName))
  }
  logger.log('')

  // Write updated config if anything changed.
  const anyUpdated = allResults.some(r => r.updated)
  const anyFailed = allResults.some(r => r.failed)
  if (anyUpdated) {
    await writeConfig(config)
    logger.log('Updated external-tools.json.')
    logger.log('')
  }

  // Report.
  logger.log('=== Summary ===')
  for (let i = 0, { length } = allResults; i < length; i += 1) {
    const r = allResults[i]!
    const status = r.failed
      ? 'FAILED'
      : r.updated
        ? 'UPDATED'
        : r.skipped
          ? 'SKIPPED'
          : 'CURRENT'
    logger.log(`  ${r.tool}: ${status} (${r.reason})`)
  }

  if (anyFailed) {
    process.exitCode = 1
  } else if (!anyUpdated) {
    logger.log('')
    logger.log('No updates needed.')
  }
}

// Exported so tests exercise the entrypoint's rejection handler directly.
export function reportMainFailure(e: unknown): void {
  logger.error(errorMessage(e))
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'updates pinned security tools and their verified integrities',
  help: 'Usage: pnpm run setup:security-tools',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
