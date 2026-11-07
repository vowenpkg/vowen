import { PackageURL } from '@fleet-registry/packageurl-js-stable'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { httpRequest } from '@fleet/lib-stable/http-request/request'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

const logger = getDefaultLogger()

interface PlatformEntry {
  asset: string
  integrity: string
}

type PlatformKey =
  | 'darwin-arm64'
  | 'darwin-x64'
  | 'linux-arm64'
  | 'linux-x64'
  | 'win32-x64'

type PlatformMap = Partial<Record<PlatformKey, PlatformEntry>>

export interface RegistryToolConfig {
  checksums?: Record<string, string> | undefined
  integrity?: string | undefined
  platforms?: PlatformMap | undefined
  purl?: string | undefined
  soakBypass?:
    | { published: string; removable: string; version: string }
    | undefined
  version: string
  versionDate?: string | undefined
}

export interface RegistryConfig {
  tools: { [name: string]: RegistryToolConfig }
}

export interface RegistryUpdateResult {
  failed?: boolean | undefined
  reason: string
  skipped: boolean
  tool: string
  updated: boolean
}

export interface RegistryUpdatePolicy {
  soakSkipReason: (config: {
    latestVersion: string
    publishedAt: string
  }) => string | undefined
  updateSoakBypass: (
    tool: RegistryToolConfig,
    version: string,
    publishedAt: string,
  ) => void
}

interface NpmPackument {
  'dist-tags': { latest: string }
  time: Record<string, string>
  versions: Record<string, { dist: { integrity: string } }>
}

interface PypiFile {
  digests: { sha256: string }
  filename: string
  upload_time_iso_8601: string
  url: string
}

interface PypiProject {
  info: { version: string }
  releases: { [version: string]: PypiFile[] }
}

interface PypiRelease {
  readonly files: readonly PypiFile[]
  readonly publishedAt: string
  readonly version: string
}

interface PypiAssets {
  readonly checksums: Record<string, string> | undefined
  readonly platforms: PlatformMap | undefined
}

const PYPI_WHEEL_PATTERNS: Readonly<Partial<Record<PlatformKey, RegExp>>> = {
  'darwin-arm64': /macosx_[^/]*_arm64\.whl$/u,
  'darwin-x64': /macosx_[^/]*_x86_64\.whl$/u,
  'linux-arm64': /manylinux_[^/]*_aarch64\.whl$/u,
  'linux-x64': /manylinux_[^/]*_x86_64\.whl$/u,
  'win32-x64': /win_amd64\.whl$/u,
}

async function requestJson<T>(url: string): Promise<T> {
  const response = await httpRequest(url)
  if (!response.ok) {
    throw new Error(`request failed: ${url}`)
  }
  return JSON.parse(await response.text()) as T
}

async function readPypiRelease(packageName: string): Promise<PypiRelease> {
  const project = await requestJson<PypiProject>(
    `https://pypi.org/pypi/${encodeURIComponent(packageName)}/json`,
  )
  const version = project.info.version
  const files = project.releases[version] ?? []
  const publishedAt = files.map(file => file.upload_time_iso_8601).toSorted()[0]
  if (!publishedAt) {
    throw new Error(`PyPI metadata omitted ${packageName}@${version}`)
  }
  return { files, publishedAt, version }
}

function readPypiAssets(
  toolConfig: RegistryToolConfig,
  files: readonly PypiFile[],
  packageName: string,
): PypiAssets {
  const platforms: PlatformMap | undefined = toolConfig.platforms
    ? {}
    : undefined
  if (platforms && toolConfig.platforms) {
    const platformKeys = Object.keys(toolConfig.platforms) as PlatformKey[]
    for (let i = 0, { length } = platformKeys; i < length; i += 1) {
      const platformKey = platformKeys[i]!
      const pattern = PYPI_WHEEL_PATTERNS[platformKey]
      const file = pattern
        ? files.find(candidate => pattern.test(candidate.filename))
        : undefined
      if (!file) {
        throw new Error(`PyPI release omitted the ${platformKey} wheel`)
      }
      platforms[platformKey] = {
        asset: file.url,
        integrity: `sha256-${Buffer.from(file.digests.sha256, 'hex').toString('base64')}`,
      }
    }
  }
  const wheelFiles = files.filter(file => file.filename.endsWith('.whl'))
  const checksums = toolConfig.checksums
    ? Object.fromEntries(
        wheelFiles.map(file => [file.filename, file.digests.sha256]),
      )
    : undefined
  if (checksums && wheelFiles.length === 0) {
    throw new Error(`PyPI release omitted wheel files for ${packageName}`)
  }
  return { checksums, platforms }
}

export async function updateNpmRegistryTool(
  config: RegistryConfig,
  toolName: string,
  policy: RegistryUpdatePolicy,
): Promise<RegistryUpdateResult> {
  logger.log(`=== Checking ${toolName} ===`)
  const toolConfig = config.tools[toolName]
  if (!toolConfig?.purl) {
    return {
      reason: 'not in config',
      skipped: true,
      tool: toolName,
      updated: false,
    }
  }
  const purl = PackageURL.fromString(toolConfig.purl)
  if (purl.type !== 'npm') {
    return {
      reason: 'not an npm purl',
      skipped: true,
      tool: toolName,
      updated: false,
    }
  }
  const packageName = purl.namespace
    ? `${purl.namespace}/${purl.name}`
    : purl.name
  try {
    const packument = await requestJson<NpmPackument>(
      `https://registry.npmjs.org/${encodeURIComponent(packageName!)}`,
    )
    const latestVersion = packument['dist-tags'].latest
    const release = packument.versions[latestVersion]
    const publishedAt = packument.time[latestVersion]
    if (!release || !publishedAt) {
      throw new Error(
        `registry metadata omitted ${packageName}@${latestVersion}`,
      )
    }
    if (latestVersion === toolConfig.version) {
      return {
        reason: 'already current',
        skipped: false,
        tool: toolName,
        updated: false,
      }
    }
    const soakReason = policy.soakSkipReason({ latestVersion, publishedAt })
    if (soakReason) {
      return {
        reason: soakReason,
        skipped: true,
        tool: toolName,
        updated: false,
      }
    }
    const currentVersion = toolConfig.version
    toolConfig.version = latestVersion
    toolConfig.purl = `pkg:npm/${packageName}@${latestVersion}`
    toolConfig.integrity = release.dist.integrity
    policy.updateSoakBypass(toolConfig, latestVersion, publishedAt)
    return {
      reason: `${currentVersion} -> ${latestVersion}`,
      skipped: false,
      tool: toolName,
      updated: true,
    }
  } catch (e) {
    return {
      failed: true,
      reason: `registry error: ${errorMessage(e)}`,
      skipped: true,
      tool: toolName,
      updated: false,
    }
  }
}

export async function updatePypiRegistryTool(
  config: RegistryConfig,
  toolName: string,
  policy: RegistryUpdatePolicy,
): Promise<RegistryUpdateResult> {
  logger.log(`=== Checking ${toolName} ===`)
  const toolConfig = config.tools[toolName]
  if (!toolConfig?.purl) {
    return {
      reason: 'not in config',
      skipped: true,
      tool: toolName,
      updated: false,
    }
  }
  const purl = PackageURL.fromString(toolConfig.purl)
  const skipReason = getPypiRegistrySkipReason(toolConfig, purl.type ?? '')
  if (skipReason) {
    return {
      reason: skipReason,
      skipped: true,
      tool: toolName,
      updated: false,
    }
  }
  try {
    const packageName = purl.name!
    const release = await readPypiRelease(packageName)
    const { publishedAt, version: latestVersion } = release
    if (latestVersion === toolConfig.version) {
      return {
        reason: 'already current',
        skipped: false,
        tool: toolName,
        updated: false,
      }
    }
    const soakReason = policy.soakSkipReason({ latestVersion, publishedAt })
    if (soakReason) {
      return {
        reason: soakReason,
        skipped: true,
        tool: toolName,
        updated: false,
      }
    }
    const { checksums, platforms } = readPypiAssets(
      toolConfig,
      release.files,
      packageName,
    )
    const currentVersion = toolConfig.version
    toolConfig.version = latestVersion
    toolConfig.purl = `pkg:pypi/${purl.name}@${latestVersion}`
    toolConfig.versionDate = publishedAt.slice(0, 10)
    if (platforms) {
      toolConfig.platforms = platforms
    }
    if (checksums) {
      toolConfig.checksums = checksums
    }
    policy.updateSoakBypass(toolConfig, latestVersion, publishedAt)
    return {
      reason: `${currentVersion} -> ${latestVersion}`,
      skipped: false,
      tool: toolName,
      updated: true,
    }
  } catch (e) {
    return {
      failed: true,
      reason: `PyPI error: ${errorMessage(e)}`,
      skipped: true,
      tool: toolName,
      updated: false,
    }
  }
}

function getPypiRegistrySkipReason(
  toolConfig: RegistryToolConfig,
  purlType: string,
): string | undefined {
  if (purlType !== 'pypi') {
    return 'not a pypi purl'
  }
  if (!toolConfig.platforms && !toolConfig.checksums) {
    return 'no platform assets or checksum map to update'
  }
  return undefined
}
