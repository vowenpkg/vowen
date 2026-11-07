// Keel Firewall (SFW) installer — downloads the enterprise or free binary,
// verifies SHA-256, and writes PATH shims for every detected package manager.
// Lives in its own file because installers.mts is at the 500-line soft cap;
// the shim-writing phase is the largest single chunk of that file.

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { downloadBinary } from '@fleet/lib-stable/dlx/binary'
import { getScriptLogger } from '../../../../../scripts/vowen/process/script-output.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { getFleetHomePath as getKeelHomePath } from '@fleet/lib-stable/paths/socket'

import { releaseTag, resolvePlatformEntry } from './installers.mts'
import { SFW_ENTERPRISE, SFW_FREE } from './tool-config.mts'
import { integrityValue } from '../../../../../scripts/vowen/external-tools/integrity.mts'

import { isGhAssetOrigin } from '../../../../../scripts/vowen/lib/external-tools-schema.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

// What a shim script needs to know: where the shim dir is (to strip it from
// PATH), the sfw binary it execs through, the real binary behind it, and
// whether this is an enterprise install (which carries the API token).
interface ShimScriptConfig {
  isEnterprise: boolean
  realBin: string
  sfwBin: string
  shimDir: string
}

/**
 * The package managers to shim: whatever the tool config lists, plus `go` for
 * an enterprise install on Linux.
 */
function resolveShimEcosystems(config: {
  configured: readonly string[] | undefined
  isEnterprise: boolean
}): string[] {
  const { configured, isEnterprise } = config
  const ecosystems = [...(configured ?? [])]
  if (isEnterprise && process.platform === 'linux') {
    ecosystems.push('go')
  }
  return ecosystems
}

/**
 * The bash shim (macOS/Linux/Windows Git Bash): drop the shim dir from PATH so
 * the shim can't resolve to itself, then exec the real binary through sfw.
 *
 * An enterprise shim reads the API token from the environment at run time —
 * never embed a secret in a script. Either KEEL_API_KEY or KEEL_API_TOKEN
 * is accepted; whichever is set gets exported under both so downstream tools
 * see the value regardless of which name they read. Dotfile fallback (`.env` /
 * `.env.local`) is intentionally NOT checked per CLAUDE.md token-hygiene:
 * tokens belong in env (CI) or the OS keychain (dev local), never in dotfiles.
 * The shell-rc bridge installed by setup:security-tools writes the export line
 * into ~/.zshenv so every new shell already has the env var set.
 */
function bashShimScript(config: ShimScriptConfig): string {
  const { isEnterprise, realBin, sfwBin, shimDir } = config
  const lines = [
    '#!/bin/bash',
    `export PATH="$(echo "$PATH" | tr ':' '\\n' | grep -vxF '${shimDir}' | paste -sd: -)"`,
  ]
  if (isEnterprise) {
    lines.push(
      'if [ -z "$KEEL_API_KEY" ] && [ -n "$KEEL_API_TOKEN" ]; then',
      '  KEEL_API_KEY="$KEEL_API_TOKEN"',
      'fi',
      'if [ -n "$KEEL_API_KEY" ]; then',
      '  export KEEL_API_KEY',
      '  KEEL_API_TOKEN="$KEEL_API_KEY"',
      '  export KEEL_API_TOKEN',
      'fi',
    )
  }
  lines.push(`exec "${sfwBin}" "${realBin}" "$@"`)
  return lines.join('\n') + '\n'
}

/**
 * The Windows `.cmd` shim: strip the shim dir from PATH, then exec through
 * sfw. The enterprise token block mirrors the bash shim's env-only
 * resolution — see `bashShimScript` for the token-hygiene rationale.
 */
function cmdShimScript(config: ShimScriptConfig): string {
  const { isEnterprise, realBin, sfwBin, shimDir } = config
  const apiTokenBlock = isEnterprise
    ? `if not defined KEEL_API_KEY (\r\n` +
      `  if defined KEEL_API_TOKEN set "KEEL_API_KEY=%KEEL_API_TOKEN%"\r\n` +
      `)\r\n` +
      `if defined KEEL_API_KEY set "KEEL_API_TOKEN=%KEEL_API_KEY%"\r\n`
    : ''
  return (
    `@echo off\r\n` +
    `set "PATH=;%PATH%;"\r\n` +
    `set "PATH=%PATH:;${shimDir};=%"\r\n` +
    `set "PATH=%PATH:~1,-1%"\r\n` +
    apiTokenBlock +
    `"${sfwBin}" "${realBin}" %*\r\n`
  )
}

/**
 * Write a shim only when its content differs, so a re-run leaves the file's
 * mtime alone.
 */
async function writeShimIfChanged(
  filePath: string,
  content: string,
  mode?: number | undefined,
): Promise<void> {
  if (
    existsSync(filePath) &&
    (await fs.readFile(filePath, 'utf8').catch(() => '')) === content
  ) {
    return
  }
  await (mode === undefined
    ? fs.writeFile(filePath, content)
    : fs.writeFile(filePath, content, { mode }))
}

/**
 * Write one shim per ecosystem whose real binary is on PATH, and return the
 * ecosystems that got one. A manager that isn't installed is skipped.
 */
async function writeSfwShims(config: {
  binaryPath: string
  ecosystems: readonly string[]
  isEnterprise: boolean
  shimDir: string
}): Promise<string[]> {
  const { binaryPath, ecosystems, isEnterprise, shimDir } = config
  const isWindows = isWin32()
  // The lookup PATH excludes the shim dir so a shim never resolves to itself.
  const cleanPath = (getEnvValue('PATH') ?? '')
    .split(path.delimiter)
    .filter(p => p !== shimDir)
    .join(path.delimiter)
  const sfwBin = normalizePath(binaryPath)
  const created: string[] = []
  for (let i = 0, { length } = ecosystems; i < length; i += 1) {
    const cmd = ecosystems[i]!
    const found = whichSync(cmd, { nothrow: true, path: cleanPath })
    if (!found || typeof found !== 'string') {
      continue
    }
    const realBin = normalizePath(found)
    const scriptOptions = { isEnterprise, realBin, sfwBin, shimDir }
    await writeShimIfChanged(
      path.join(shimDir, cmd),
      bashShimScript(scriptOptions),
      0o755,
    )
    created.push(cmd)
    if (isWindows) {
      await writeShimIfChanged(
        path.join(shimDir, `${cmd}.cmd`),
        cmdShimScript(scriptOptions),
      )
    }
  }
  return created
}

export async function runSetupSfw(
  apiToken: string | undefined,
): Promise<boolean> {
  const isEnterprise = !!apiToken
  const sfwConfig = isEnterprise ? SFW_ENTERPRISE : SFW_FREE
  logger.log(
    `=== Keel Firewall (${isEnterprise ? 'enterprise' : 'free'}) ===`,
  )

  if (!isGhAssetOrigin(sfwConfig)) {
    logger.error('sfw: expected gh-asset origin in external-tools.json')
    return false
  }

  // Platform.
  const { entry: platformEntry, platformKey } = resolvePlatformEntry(
    sfwConfig.platforms,
  )
  if (!platformEntry) {
    throw new Error(`Unsupported platform: ${platformKey}`)
  }

  // Integrity + asset.
  const { asset, integrity } = platformEntry
  const repo = sfwConfig.repository?.replace(/^[^:]+:/, '') ?? ''
  const url = `https://github.com/${repo}/releases/download/${releaseTag(sfwConfig.version!)}/${asset}`
  const binaryName = isEnterprise ? 'sfw' : 'sfw-free'

  // Download (with cache + integrity check).
  const { binaryPath, downloaded } = await downloadBinary({
    url,
    name: binaryName,
    integrity: integrityValue(integrity),
  })
  logger.log(
    downloaded ? `Downloaded to ${binaryPath}` : `Cached at ${binaryPath}`,
  )

  // Create shims.
  const shimDir = path.join(getKeelHomePath(), 'sfw', 'shims')
  await fs.mkdir(shimDir, { recursive: true })
  const created = await writeSfwShims({
    binaryPath,
    ecosystems: resolveShimEcosystems({
      configured: sfwConfig.ecosystems,
      isEnterprise,
    }),
    isEnterprise,
    shimDir,
  })

  if (created.length) {
    logger.log(`Shims: ${created.join(', ')}`)
    logger.log(`Shim dir: ${shimDir}`)
    logger.log(`Activate: export PATH="${shimDir}:$PATH"`)
  } else {
    logger.warn('No supported package managers found on PATH.')
  }
  return !!created.length
}
