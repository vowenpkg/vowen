/**
 * Dependency-free pnpm archive cache for pre-install tooling.
 */
// oxlint-disable-next-line vowen/prefer-async-spawn -- pre-install bootstrap
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

const extractions = new Set()
let cleanupRegistered = false

function removePnpmExtraction(directory) {
  // oxlint-disable-next-line vowen/prefer-safe-delete -- dep-0 bootstrap
  rmSync(directory, { recursive: true, force: true })
  extractions.delete(directory)
}

function cleanPnpmExtractions() {
  for (const directory of extractions) {
    removePnpmExtraction(directory)
  }
}

export function pnpmArchivePath(cacheDir, asset, integrity) {
  if (
    path.basename(asset) !== asset ||
    !/^pnpm-[a-z0-9-]+\.(?:tar\.gz|zip)$/.test(asset)
  ) {
    throw new Error(
      'Invalid pnpm archive name; expected a native release basename. Repair the tool pin.',
    )
  }
  const identity = crypto.createHash('sha512').update(integrity).digest('hex')
  return path.join(cacheDir, `${identity}-${asset}`)
}

export function pnpmExtractionCommand(asset, config) {
  const { directory, platform = process.platform } = config
  if (asset.endsWith('.zip')) {
    if (platform === 'win32') {
      return {
        __proto__: null,
        command: 'powershell',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Expand-Archive -LiteralPath $env:VOWEN_PNPM_ARCHIVE -DestinationPath $env:VOWEN_PNPM_EXTRACT -Force',
        ],
        env: {
          ...process.env,
          VOWEN_PNPM_ARCHIVE: path.join(directory, asset),
          VOWEN_PNPM_EXTRACT: directory,
        },
      }
    }
    return {
      __proto__: null,
      command: 'unzip',
      args: ['-qo', asset, '-d', directory],
    }
  }
  return { __proto__: null, command: 'tar', args: ['-xf', asset] }
}

function verifyPnpmArchive(bytes, integrity) {
  // SRI hash algorithm followed by a base64 digest with optional padding.
  const match = /^(sha(?:256|384|512))-([A-Za-z0-9+/]+={0,2})$/.exec(integrity)
  if (!match) {
    throw new Error(
      'Invalid pnpm archive integrity; expected SRI. Repair the tool pin.',
    )
  }
  const actual = crypto.createHash(match[1]).update(bytes).digest('base64')
  if (actual.replace(/=+$/, '') !== match[2].replace(/=+$/, '')) {
    throw new Error(
      'Corrupt pnpm archive cache; bytes differ from the canonical SRI. Refresh the pinned archive online.',
    )
  }
}

function readPnpmArchive(archivePath, integrity) {
  let bytes
  try {
    const status = lstatSync(archivePath)
    if (!status.isFile()) {
      throw new Error(
        'Invalid pnpm archive cache entry; expected a regular file. Repair the cache.',
      )
    }
    bytes = readFileSync(archivePath)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  verifyPnpmArchive(bytes, integrity)
  return bytes
}

function activatePnpmBinary(binPath, config) {
  const { directory, version } = config
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const staging = mkdtempSync(path.join(directory, '.pnpm-activate-'))
  try {
    const staged = path.join(staging, path.basename(binPath))
    copyFileSync(binPath, staged)
    chmodSync(staged, 0o500)
    const result = spawnSync(staged, ['--version'], {
      cwd: staging,
      env: { ...process.env, pnpm_config_pm_on_fail: 'ignore' },
      encoding: 'utf8',
      timeout: 10_000,
    })
    if (result.status !== 0 || result.stdout?.trim() !== version) {
      throw new Error(
        'Managed pnpm activation failed its version check. Where: staged rack binary. Wanted the canonical version. Repair the verified archive.',
      )
    }
    const target = path.join(directory, path.basename(binPath))
    renameSync(staged, target)
    return target
  } finally {
    removePnpmExtraction(staging)
  }
}

export function installCachedPnpm(config) {
  const { asset, cacheDir, integrity, installer, offline, url } = config
  const archivePath = pnpmArchivePath(cacheDir, asset, integrity)
  let bytes = readPnpmArchive(archivePath, integrity)
  if (!bytes && offline) {
    throw new Error(
      'Verified pnpm archive is absent; offline mode cannot download it. Install the pinned tool online first.',
    )
  }
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-'))
  try {
    chmodSync(directory, 0o700)
    const archive = path.join(directory, asset)
    if (!bytes) {
      const result = spawnSync(
        process.execPath,
        [installer, url, integrity, directory, '--archive-only'],
        { stdio: 'inherit' },
      )
      if (result.status !== 0) {
        throw new Error(
          'pnpm archive download failed. Check registry access and retry the pinned update.',
        )
      }
      bytes = readPnpmArchive(archive, integrity)
      if (!bytes) {
        throw new Error(
          'pnpm installer did not retain its verified archive. Repair the bootstrap installer.',
        )
      }
      mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
      const staging = mkdtempSync(path.join(cacheDir, '.pnpm-'))
      try {
        const staged = path.join(staging, asset)
        writeFileSync(staged, bytes, { mode: 0o600, flag: 'wx' })
        renameSync(staged, archivePath)
      } finally {
        removePnpmExtraction(staging)
      }
    }
    writeFileSync(archive, bytes, { mode: 0o600 })
    const extraction = pnpmExtractionCommand(asset, { directory })
    const result = spawnSync(extraction.command, extraction.args, {
      cwd: directory,
      env: extraction.env,
      stdio: 'pipe',
    })
    if (result.status !== 0) {
      throw new Error(
        'pnpm archive extraction failed. Repair tar and retry the pinned update.',
      )
    }
    const binPath = path.join(
      directory,
      asset.endsWith('.zip') ? 'pnpm.exe' : 'pnpm',
    )
    if (!lstatSync(binPath).isFile()) {
      throw new Error(
        'Invalid pnpm executable in verified archive; expected a regular file. Repair the tool pin.',
      )
    }
    chmodSync(binPath, 0o500)
    if (config.activation) {
      const activated = activatePnpmBinary(binPath, config.activation)
      removePnpmExtraction(directory)
      return activated
    }
    extractions.add(directory)
    if (!cleanupRegistered) {
      process.once('exit', cleanPnpmExtractions)
      cleanupRegistered = true
    }
    return binPath
  } catch (error) {
    removePnpmExtraction(directory)
    throw error
  }
}
