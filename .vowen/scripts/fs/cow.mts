/**
 * @file Strict zero-copy Copy-on-Write (APFS clonefile / Btrfs & XFS reflink)
 *   filesystem helpers. Never silently falls back to byte copying.
 */

import { spawnSync } from 'node:child_process'
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from './safe.mts'

export type CowMethod = 'cp-c' | 'cp-reflink' | 'ficlone'

export type CowProbeResult =
  | {
      readonly supported: true
      readonly device: number
      readonly method: CowMethod
    }
  | {
      readonly supported: false
      readonly reason: 'cross-device' | 'unsupported-fs' | 'probe-error'
      readonly detail?: string | undefined
    }

export type CowDirectoryCloneResult =
  | { readonly ok: true; readonly method: CowMethod }
  | { readonly ok: false; readonly reason: string }

const NO_REFLINK_ERRNOS = new Set([
  'EXDEV',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EPERM',
  'EINVAL',
  'EACCES',
  'EROFS',
])

const probeCache = new Map<string, CowProbeResult>()
let probeNonce = 0

export function resetCowProbeCache(): void {
  probeCache.clear()
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function platformCowMethod(): CowMethod {
  if (process.platform === 'darwin') {
    return 'cp-c'
  }
  if (process.platform === 'linux') {
    return 'cp-reflink'
  }
  return 'ficlone'
}

export function probeCowSupport(
  sourceDir: string,
  targetDir: string,
): CowProbeResult {
  let srcDev: number
  let dstDev: number
  try {
    srcDev = lstatSync(sourceDir).dev
    dstDev = lstatSync(targetDir).dev
  } catch (error) {
    return {
      supported: false,
      reason: 'probe-error',
      detail: errorCode(error) ?? errorMessage(error),
    }
  }

  if (srcDev !== dstDev) {
    return { supported: false, reason: 'cross-device' }
  }

  const cacheKey = `${srcDev}:${dstDev}`
  const cached = probeCache.get(cacheKey)
  if (cached) {
    return cached
  }

  probeNonce += 1
  const prefix = `.vowen-cow-probe-${process.pid}-${probeNonce}`
  const probeSrc = path.join(targetDir, `${prefix}-src`)
  const probeDst = path.join(targetDir, `${prefix}-dst`)

  const cloneFlag =
    process.platform === 'darwin'
      ? constants.COPYFILE_FICLONE
      : constants.COPYFILE_FICLONE_FORCE

  try {
    writeFileSync(probeSrc, 'x')
    copyFileSync(probeSrc, probeDst, cloneFlag)
    const result: CowProbeResult = {
      supported: true,
      device: dstDev,
      method: platformCowMethod(),
    }
    probeCache.set(cacheKey, result)
    return result
  } catch (error) {
    const code = errorCode(error)
    if (code !== undefined && NO_REFLINK_ERRNOS.has(code)) {
      const result: CowProbeResult = {
        supported: false,
        reason: 'unsupported-fs',
        detail: code,
      }
      probeCache.set(cacheKey, result)
      return result
    }
    return {
      supported: false,
      reason: 'probe-error',
      detail: code ?? errorMessage(error),
    }
  } finally {
    for (const file of [probeSrc, probeDst]) {
      try {
        unlinkSync(file)
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          // Ignore cleanup errors on probe files.
        }
      }
    }
  }
}

export function cowCloneFileSync(src: string, dst: string): void {
  const stat = lstatSync(src)
  if (stat.isSymbolicLink()) {
    symlinkSync(readlinkSync(src), dst)
    return
  }
  const cloneFlag =
    process.platform === 'darwin'
      ? constants.COPYFILE_FICLONE
      : constants.COPYFILE_FICLONE_FORCE
  copyFileSync(src, dst, cloneFlag)
}

function cloneTreeFicloneSync(srcDir: string, dstDir: string): void {
  mkdirSync(dstDir, { recursive: true })
  const entries = readdirSync(srcDir, { withFileTypes: true })
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const childSrc = path.join(srcDir, entry.name)
    const childDst = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      cloneTreeFicloneSync(childSrc, childDst)
    } else {
      cowCloneFileSync(childSrc, childDst)
    }
  }
}

function cleanupPartialDir(dstDir: string): void {
  try {
    safeDeleteSync(dstDir, { allowedDirs: [path.dirname(dstDir)] })
  } catch {
    // Best-effort cleanup of failed clone destination.
  }
}

export function cowCloneDirectorySync(
  srcDir: string,
  dstDir: string,
): CowDirectoryCloneResult {
  const dstParent = path.dirname(dstDir)
  const probe = probeCowSupport(srcDir, dstParent)
  if (!probe.supported) {
    return { ok: false, reason: probe.reason }
  }

  let dstExists = false
  try {
    lstatSync(dstDir)
    dstExists = true
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      return { ok: false, reason: errorCode(error) ?? errorMessage(error) }
    }
  }
  if (dstExists) {
    return { ok: false, reason: 'destination-exists' }
  }

  try {
    if (probe.method === 'cp-c' || probe.method === 'cp-reflink') {
      const args =
        probe.method === 'cp-c'
          ? ['-cRp', srcDir, dstDir]
          : ['-a', '--reflink=always', srcDir, dstDir]
      const res = spawnSync('cp', args, { stdio: 'pipe', encoding: 'utf8' })
      if (res.status !== 0) {
        cleanupPartialDir(dstDir)
        return {
          ok: false,
          reason:
            res.stderr?.trim() ||
            res.error?.message ||
            `cp exited with status ${String(res.status)}`,
        }
      }
      return { ok: true, method: probe.method }
    }
    cloneTreeFicloneSync(srcDir, dstDir)
    return { ok: true, method: 'ficlone' }
  } catch (error) {
    cleanupPartialDir(dstDir)
    return { ok: false, reason: errorCode(error) ?? errorMessage(error) }
  }
}

export function cowClonePathSync(
  src: string,
  dst: string,
): CowDirectoryCloneResult {
  let stat
  try {
    stat = lstatSync(src)
  } catch (error) {
    return { ok: false, reason: errorCode(error) ?? errorMessage(error) }
  }

  if (stat.isDirectory()) {
    return cowCloneDirectorySync(src, dst)
  }

  const dstParent = path.dirname(dst)
  const probe = probeCowSupport(src, dstParent)
  if (!probe.supported) {
    return { ok: false, reason: probe.reason }
  }

  try {
    cowCloneFileSync(src, dst)
    return { ok: true, method: probe.method }
  } catch (error) {
    return { ok: false, reason: errorCode(error) ?? errorMessage(error) }
  }
}
