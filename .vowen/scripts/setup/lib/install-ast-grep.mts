/**
 * @file Zero-dep bootstrap installer for ast-grep (sg) — structural AST
 *   search, lint, and rewrite CLI. Per-platform zip archive containing
 *   `ast-grep` (and the legacy `sg` wrapper): version, tag, and per-platform
 *   asset/integrity come from external-tools.json, downloaded + SRI-verified +
 *   extracted by lib/install-tool.mts, with `ast-grep` and `sg` shims in bin/
 *   both pointing directly to the racked `ast-grep` executable. Imports only
 *   bootstrap-common.mts + `node:`.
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

export function astGrepExecutableName(platform, binaryName = 'ast-grep') {
  return platform.startsWith('win32') ? `${binaryName}.exe` : binaryName
}

export function astGrepReleaseUrl(repository, tag, asset) {
  const repo = String(repository || '').replace(/^github:/, '')
  return `https://github.com/${repo}/releases/download/${tag}/${asset}`
}

export function installAstGrep(platform = detectPlatform()) {
  const version = jq('ast-grep', 'version')
  const tag = jq('ast-grep', 'tag') || version
  const asset = jq('ast-grep', 'platforms', platform, 'asset')
  const integrity = jq('ast-grep', 'platforms', platform, 'integrity')
  const binaryName = jq('ast-grep', 'binaryName') || 'ast-grep'
  const repository = jq('ast-grep', 'repository')
  if (!version || !tag || !asset || !integrity || !repository) {
    warn(`ast-grep missing external-tools pin for ${platform}`)
    return undefined
  }

  const exe = astGrepExecutableName(platform, binaryName)
  const destDir = path.join(RACK_DIR, 'ast-grep', version)
  const astGrepBin = path.join(destDir, exe)
  if (existsSync(astGrepBin)) {
    warn(`ast-grep@${version} already installed at ${astGrepBin}`)
  } else {
    warn(`Installing ast-grep@${version} (${asset}) at ${destDir}`)
    if (
      !installTool(
        astGrepReleaseUrl(repository, tag, asset),
        integrity,
        destDir,
        exe,
      )
    ) {
      warn('ast-grep install failed; skipping shim')
      return undefined
    }
    if (!existsSync(astGrepBin)) {
      warn(`ast-grep archive did not contain ${exe}; skipping shim`)
      return undefined
    }
    chmodSync(astGrepBin, 0o755)
    warn(`ast-grep@${version} installed at ${astGrepBin}`)
  }

  const shimPath = writeShim(BIN_DIR, binaryName, { exec: astGrepBin })
  warn(`ast-grep shim at ${shimPath}`)
  if (binaryName !== 'sg') {
    const sgShim = writeShim(BIN_DIR, 'sg', { exec: astGrepBin })
    warn(`sg shim at ${sgShim}`)
  }
  return astGrepBin
}
