/**
 * @file Explicit pgbot installer. pgbot is racked only when a developer runs
 *   setup:pgbot, because exposing its MCP server is opt-in.
 */

import { chmodSync, existsSync } from 'node:fs'
import path from 'node:path'

import {
  BIN_DIR,
  detectPlatform,
  installTool,
  jq,
  RACK_DIR,
  warn,
  writeShim,
} from './bootstrap-common.mts'

export function pgbotExecutableName(platform, binaryName = 'pgbot') {
  return platform.startsWith('win32') ? `${binaryName}.exe` : binaryName
}

export function pgbotReleaseUrl(repository, version, asset) {
  const repo = String(repository || '').replace(/^github:/, '')
  return `https://github.com/${repo}/releases/download/v${version}/${asset}`
}

export function installPgbot(platform = detectPlatform()) {
  const version = jq('pgbot', 'version')
  const asset = jq('pgbot', 'platforms', platform, 'asset')
  const integrity = jq('pgbot', 'platforms', platform, 'integrity')
  const binaryName = jq('pgbot', 'binaryName') || 'pgbot'
  const repository = jq('pgbot', 'repository')
  if (!version || !asset || !integrity || !repository) {
    warn(`pgbot missing external-tools pin for ${platform}`)
    return undefined
  }

  const exe = pgbotExecutableName(platform, binaryName)
  const destDir = path.join(RACK_DIR, 'pgbot', version)
  const pgbotBin = path.join(destDir, exe)
  if (existsSync(pgbotBin)) {
    warn(`pgbot@${version} already installed at ${pgbotBin}`)
  } else {
    warn(`Installing pgbot@${version} (${asset}) at ${destDir}`)
    if (
      !installTool(
        pgbotReleaseUrl(repository, version, asset),
        integrity,
        destDir,
        exe,
      )
    ) {
      warn('pgbot install failed; skipping shim')
      return undefined
    }
    if (!existsSync(pgbotBin)) {
      warn(`pgbot archive did not contain ${exe}; skipping shim`)
      return undefined
    }
    chmodSync(pgbotBin, 0o755)
    warn(`pgbot@${version} installed at ${pgbotBin}`)
  }

  const shimPath = writeShim(BIN_DIR, binaryName, { exec: pgbotBin })
  warn(`pgbot shim at ${shimPath}`)
  return pgbotBin
}
