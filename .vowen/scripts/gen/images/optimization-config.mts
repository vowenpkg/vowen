import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

export const IMAGE_OPTIMIZATION_CONFIG = '.config/image-optimization.json'
export const OPTIMIZATION_CACHE_VERSION = 1
export const IMAGE_GIT_PATHSPECS = [
  ':(icase)*.png',
  ':(icase)*.jpg',
  ':(icase)*.jpeg',
  ':(icase)*.jxl',
  ':(icase)*.svg',
] as const
export const IMAGE_ASSET_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.jxl',
  '.svg',
])

export interface ImageIgnore {
  readonly path: string
  readonly reason: string
}

export interface ImageOptimizationConfig {
  readonly ignores: readonly ImageIgnore[]
}

export function imageAssetPaths(files: readonly string[]): string[] {
  return files.filter(file =>
    IMAGE_ASSET_EXTENSIONS.has(path.extname(file).toLowerCase()),
  )
}

export function parseImageOptimizationConfig(
  source: string,
): ImageOptimizationConfig {
  function isRecord(candidate: unknown): candidate is Record<string, unknown> {
    return (
      candidate !== null &&
      typeof candidate === 'object' &&
      !Array.isArray(candidate)
    )
  }

  function parseEntry(entry: unknown, index: number): ImageIgnore {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(key => key !== 'path' && key !== 'reason') ||
      !('path' in entry) ||
      !('reason' in entry)
    ) {
      throw new Error(
        `Image ignore ${index + 1} must have path and reason fields.`,
      )
    }
    const imagePath = entry.path
    const reason = entry.reason
    if (
      typeof imagePath !== 'string' ||
      imagePath.length === 0 ||
      path.isAbsolute(imagePath) ||
      /^[A-Za-z]:/u.test(imagePath) ||
      imagePath.includes('\\') ||
      imagePath.split('/').some(part => ['', '.', '..'].includes(part))
    ) {
      throw new Error(
        `Image ignore ${index + 1} path must be a normalized repository-relative path.`,
      )
    }
    if (typeof reason !== 'string' || reason.trim().length < 12) {
      throw new Error(
        `Image ignore ${index + 1} needs a specific reason of at least 12 characters.`,
      )
    }
    if (!IMAGE_ASSET_EXTENSIONS.has(path.extname(imagePath).toLowerCase())) {
      throw new Error(
        `Image ignore ${index + 1} must name a supported image asset.`,
      )
    }
    return { path: imagePath, reason: reason.trim() }
  }

  const value: unknown = JSON.parse(source)
  if (
    !isRecord(value) ||
    Object.keys(value).some(key => key !== 'ignores' && key !== '$schema') ||
    !Array.isArray(value.ignores) ||
    ('$schema' in value && typeof value.$schema !== 'string')
  ) {
    throw new Error(
      `${IMAGE_OPTIMIZATION_CONFIG} must contain an ignores array.`,
    )
  }
  const ignores = value.ignores.map(parseEntry)
  const paths = ignores.map(entry => entry.path)
  if (new Set(paths).size !== paths.length) {
    const duplicate = paths.find(
      (imagePath, index) => paths.indexOf(imagePath) !== index,
    )
    throw new Error(`Duplicate image ignore path: ${duplicate}`)
  }
  return { ignores }
}

export function validateImageIgnores(
  ignores: readonly ImageIgnore[],
  imagePaths: readonly string[],
  exists: (file: string) => boolean = file => {
    try {
      return lstatSync(file).isFile()
    } catch {
      return false
    }
  },
): string[] {
  const images = new Set(imagePaths)
  return ignores.flatMap(({ path: imagePath }) => {
    if (!images.has(imagePath) || !exists(imagePath)) {
      return [`Stale image ignore: ${imagePath}`]
    }
    return []
  })
}

export function isOptimizationCacheDisabled(): boolean {
  return (
    process.env.VOWEN_NO_CACHE === '1' ||
    process.env.VOWEN_NO_CACHE === 'true'
  )
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

export function readInstalledPackageVersion(
  root: string,
  packageName: string,
): string {
  try {
    const raw = readFileSync(
      path.join(root, 'node_modules', packageName, 'package.json'),
      'utf8',
    )
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed &&
      typeof parsed === 'object' &&
      'version' in parsed &&
      typeof parsed.version === 'string'
    ) {
      return parsed.version
    }
  } catch {}
  return 'unknown'
}

export function loadOptimizationCache(
  root: string,
  relativePath: string,
  fingerprint: string,
): Set<string> {
  try {
    const raw = readFileSync(path.join(root, relativePath), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('version' in parsed) ||
      parsed.version !== OPTIMIZATION_CACHE_VERSION ||
      !('fingerprint' in parsed) ||
      parsed.fingerprint !== fingerprint ||
      !('ok' in parsed) ||
      !Array.isArray(parsed.ok)
    ) {
      return new Set()
    }
    const entries = new Set<string>()
    for (const item of parsed.ok) {
      if (typeof item === 'string') {
        entries.add(item)
      }
    }
    return entries
  } catch {
    return new Set()
  }
}

export function saveOptimizationCache(
  root: string,
  relativePath: string,
  fingerprint: string,
  entries: ReadonlySet<string>,
): void {
  const target = path.join(root, relativePath)
  const temp = `${target}.${process.pid}.tmp`
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(
      temp,
      JSON.stringify({
        version: OPTIMIZATION_CACHE_VERSION,
        fingerprint,
        ok: [...entries].toSorted(),
      }) + '\n',
      'utf8',
    )
    renameSync(temp, target)
  } catch {}
}
