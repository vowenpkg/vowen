import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import {
  downloadAndSri,
  ghApiLatestRelease,
  versionFromTag,
} from './update-shared.mts'

import type { Config, GhRelease, PlatformEntry } from './update-shared.mts'

interface UpdateResult {
  failed?: boolean | undefined
  reason: string
  skipped: boolean
  tool: string
  updated: boolean
}

const logger = getDefaultLogger()

function sfwUpdateReason(config: {
  currentVersion: string
  integrityChanged: boolean
  latestVersion: string
}): string {
  return config.integrityChanged
    ? 'integrity updated'
    : `${config.currentVersion} -> ${config.latestVersion}`
}

export async function updateSfwTool(
  config: Config,
  toolName: string,
): Promise<UpdateResult> {
  const toolConfig = config.tools[toolName]
  if (!toolConfig) {
    return {
      tool: toolName,
      skipped: true,
      updated: false,
      reason: 'not in config',
    }
  }

  const repo = toolConfig.repository?.replace(/^[^:]+:/, '')
  if (!repo) {
    return {
      tool: toolName,
      skipped: true,
      updated: false,
      reason: 'no repository',
    }
  }

  let release: GhRelease
  try {
    release = await ghApiLatestRelease(repo)
  } catch (e) {
    const msg = errorMessage(e)
    logger.warn(`Failed to fetch ${toolName} releases: ${msg}`)
    return {
      failed: true,
      tool: toolName,
      skipped: true,
      updated: false,
      reason: `API error: ${msg}`,
    }
  }

  logger.log(
    `  ${toolName}: latest ${release.tag_name} (published ${release.published_at.slice(0, 10)})`,
  )

  const platforms = toolConfig.platforms ?? {}
  const latestVersion = versionFromTag(release.tag_name)
  const versionChanged = latestVersion !== toolConfig.version
  const verifiedPlatforms: Array<{
    entry: PlatformEntry
    integrity: string
  }> = []
  let integrityChanged = false
  let allFound = true

  // Each entry already names its own asset, so the filename is read rather
  // than rebuilt from the platform key. sfw's asset names do not follow one
  // pattern (`sfw-free-macos-x86_64` beside `sfw-free-linux-arm64`), and a
  // rebuilt name silently misses the odd one out.
  for (const { 0: platformKey, 1: entry } of Object.entries(platforms)) {
    if (!entry) {
      logger.warn(`    ${platformKey}: missing platform configuration`)
      allFound = false
      continue
    }
    const assetName = entry.asset
    const asset = release.assets.find(a => a.name === assetName)
    const url = asset
      ? asset.browser_download_url
      : `https://github.com/${repo}/releases/download/${release.tag_name}/${assetName}`
    logger.log(`    Computing integrity for ${assetName}...`)
    try {
      const integrity = await downloadAndSri(url)
      verifiedPlatforms.push({ entry, integrity })
      if (entry.integrity !== integrity) {
        logger.log(
          `    ${platformKey}: ${entry.integrity.slice(0, 20)}... -> ${integrity.slice(0, 20)}...`,
        )
        integrityChanged = true
      }
    } catch (e) {
      const msg = errorMessage(e)
      logger.warn(`    Failed to download ${assetName}: ${msg}`)
      allFound = false
    }
  }

  if (!allFound) {
    logger.warn(
      `  Some ${toolName} assets could not be downloaded. Skipping update.`,
    )
    return {
      failed: true,
      tool: toolName,
      skipped: true,
      updated: false,
      reason: 'incomplete downloads',
    }
  }

  if (versionChanged || integrityChanged) {
    const currentVersion = toolConfig.version
    toolConfig.version = latestVersion
    // Written back into each platform entry, which is where the installer
    // reads integrity from. There is no sibling map: integrity lives per
    // platform because that is the granularity a download is verified at.
    for (const { entry, integrity } of verifiedPlatforms) {
      entry.integrity = integrity
    }
    return {
      tool: toolName,
      skipped: false,
      updated: true,
      reason: sfwUpdateReason({
        currentVersion,
        integrityChanged,
        latestVersion,
      }),
    }
  }

  return {
    tool: toolName,
    skipped: false,
    updated: false,
    reason: 'already current',
  }
}

export async function updateSfw(config: Config): Promise<UpdateResult[]> {
  logger.log('=== Checking SFW ===')
  logger.log('keel-owned tool: soak time not enforced.')

  const results: UpdateResult[] = []

  logger.log('')
  results.push(await updateSfwTool(config, 'sfw-free'))

  logger.log('')
  results.push(await updateSfwTool(config, 'sfw-enterprise'))

  return results
}
