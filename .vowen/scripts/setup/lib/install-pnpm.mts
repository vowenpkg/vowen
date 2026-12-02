/**
 * @file Zero-dep bootstrap installer for pnpm — version + per-platform
 *   asset/integrity from external-tools.json, downloaded + SRI-verified +
 *   extracted by lib/install-tool.mjs. An npm-registry tarball uses a Node
 *   wrapper; native release archives provide the executable directly. Part
 *   of the from-scratch bootstrap (runs before node_modules); imports only the
 *   sibling bootstrap-common.mjs + `node:`.
 */

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
// No lib spawn wrapper on disk yet.
// oxlint-disable-next-line vowen/prefer-async-spawn -- pre-pnpm bootstrap
import { spawnSync } from 'node:child_process'
import path from 'node:path'

import {
  detectPlatform,
  installTool,
  LIB,
  log,
  PNPM_DIR,
  resolveLibHelper,
  TOOLS_FILE,
  warn,
} from './bootstrap-common.mts'
import { refreshPnpmShim } from '../vpg/tools.mts'
import { installCachedPnpm } from './pnpm/cache.mts'

function pnpmInstallInputs(platform, tool) {
  const version = tool?.version
  if (!version) {
    warn('× pnpm version missing from external-tools.json')
    process.exit(1)
  }
  const entry = tool.platforms?.[platform]
  const asset = entry?.asset
  const integrity =
    typeof entry?.integrity === 'string'
      ? entry.integrity
      : entry?.integrity?.value
  if (!asset || !integrity) {
    warn(`× pnpm has no asset/integrity for ${platform} at v${version}`)
    process.exit(1)
  }
  const source = entry.source
  const binaryRel = entry.binary
  const isZip = asset.endsWith('.zip')
  const pnpmBin = path.join(PNPM_DIR, isZip ? 'pnpm.exe' : 'pnpm')
  return {
    __proto__: null,
    asset,
    integrity,
    source,
    binaryRel,
    version,
    pnpmBin,
  }
}

export function installPnpm(platform, options = {}) {
  const selection = pnpmInstallInputs(
    platform ?? detectPlatform().replace(/^win-/, 'win32-'),
    options.tool ?? JSON.parse(readFileSync(TOOLS_FILE, 'utf8')).tools.pnpm,
  )
  const { source, asset, integrity, version } = selection
  if (options.tool || options.offline || options.activate) {
    if (source === 'npm-registry') {
      throw new Error(
        'Verified pnpm updates require a native release archive. Update the tool pin.',
      )
    }
    const installed = installCachedPnpm({
      activation: options.activate
        ? { directory: PNPM_DIR, version }
        : undefined,
      asset,
      cacheDir: path.join(PNPM_DIR, 'archives'),
      integrity,
      installer: resolveLibHelper('install-tool', LIB),
      offline: options.offline,
      url: `https://github.com/pnpm/pnpm/releases/download/v${version}/${asset}`,
    })
    if (options.activate) {
      refreshPnpmShim(installed)
    }
    return installed
  }
  return installPnpmRack(selection)
}

function installPnpmRack(config) {
  const { source, asset, integrity, version, binaryRel, pnpmBin } = config
  // Idempotent: pinned version already the active one here?
  if (existsSync(pnpmBin)) {
    const v = spawnSync(pnpmBin, ['--version'], { encoding: 'utf8' })
    if (
      v.status === 0 &&
      typeof v.stdout === 'string' &&
      v.stdout.trim() === version
    ) {
      log(`✓ pnpm@${version} already installed at ${pnpmBin}`)
      return pnpmBin
    }
  }

  const url =
    source === 'npm-registry'
      ? `https://registry.vlt.io/upstream/npm/pnpm/-/${asset}`
      : `https://github.com/pnpm/pnpm/releases/download/v${version}/${asset}`
  log(`Installing pnpm@${version} (${asset}) → ${PNPM_DIR}`)
  if (!installTool(url, integrity, PNPM_DIR)) {
    warn('× pnpm install failed')
    process.exit(1)
  }
  // npm-registry source = a JS tarball, not a native binary: write a wrapper
  // that runs it through the system Node (matches the CI action exactly).
  if (source === 'npm-registry') {
    const binaryPath = path.join(PNPM_DIR, binaryRel || '')
    if (!binaryRel || !existsSync(binaryPath)) {
      warn(`× pnpm npm-registry tarball missing ${binaryRel} after extract`)
      process.exit(1)
    }
    writeFileSync(pnpmBin, `#!/bin/bash\nexec node "${binaryPath}" "$@"\n`)
    chmodSync(pnpmBin, 0o755)
  }
  log(`✓ pnpm@${version} → ${pnpmBin}`)
  return pnpmBin
}
