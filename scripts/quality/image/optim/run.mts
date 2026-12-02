import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isMainModule } from '../../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

import {
  IMAGE_GIT_PATHSPECS,
  imageAssetPaths,
  IMAGE_OPTIMIZATION_CONFIG,
  isOptimizationCacheDisabled,
  loadOptimizationCache,
  parseImageOptimizationConfig,
  readInstalledPackageVersion,
  saveOptimizationCache,
  sha256Hex,
  validateImageIgnores,
} from '../../../../.vowen/scripts/gen/images/optimization-config.mts'
import type {
  ImageIgnore,
  ImageOptimizationConfig,
} from '../../../../.vowen/scripts/gen/images/optimization-config.mts'
import { spawnSync } from '../../../../.vowen/scripts/process/child-process.mts'
import type * as JxlOptimizeModule from '../../../../.vowen/scripts/gen/jxl/optimize.mts'
import { optimizeJpegAsset } from './jpeg.mts'
import { optimizeJxlAsset } from './jxl.mts'
import { optimizePngAsset, readOxipngConfigVersion } from './png.mts'
import { RASTER_QUALITY_TARGETS } from './shared.mts'
import type {
  ImageOptimizationResult,
  RasterOptimizeOptions,
  RasterRunner,
} from './shared.mts'

export const RASTER_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.jxl'])
const IMAGE_OPT_CACHE_REL = '.cache/vowen/image-opt.json'

function imageCacheFingerprint(root: string): string {
  return [
    `slimdeer@${readInstalledPackageVersion(root, 'oxlint-plugin-slimdeer')}`,
    `oxipng@${readOxipngConfigVersion(root)}`,
    `targets=${RASTER_QUALITY_TARGETS.join(',')}`,
    'png-compare=oxipng+slimdeer-v1',
  ].join('|')
}

export function assertRegularImageAsset(file: string): void {
  if (!RASTER_EXTENSIONS.has(path.extname(file).toLowerCase())) {
    throw new Error(`Unsupported image asset: ${file}`)
  }
  const sourceStat = lstatSync(file)
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error(`Expected a regular image asset: ${file}`)
  }
}

export async function optimizeImageAsset(
  file: string,
  options: RasterOptimizeOptions & {
    runOxipng?: RasterRunner | undefined
    optimizeJxl?: typeof JxlOptimizeModule.optimizeJxlFile
  } = {},
): Promise<ImageOptimizationResult> {
  const extension = path.extname(file).toLowerCase()
  if (extension === '.jxl') {
    return optimizeJxlAsset(file, options)
  }
  assertRegularImageAsset(path.resolve(file))
  if (extension === '.png') {
    return optimizePngAsset(file, options)
  }
  return optimizeJpegAsset(file, options)
}

export async function main(
  options: {
    root?: string | undefined
    listFiles?: (root: string) => string[]
    readConfig?: (file: string) => string
    exists?: (file: string) => boolean
    optimize?: typeof optimizeImageAsset
    fix?: boolean
    log?: (message: string) => void
  } = {},
): Promise<number> {
  function trackedFiles(root: string): string[] {
    if (options.listFiles) {
      return options.listFiles(root)
    }
    const result = spawnSync(
      'git',
      [
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        ...IMAGE_GIT_PATHSPECS,
      ],
      { cwd: root, stdio: 'pipe' },
    )
    if (result.status !== 0) {
      throw new Error('Could not list repository files for image lint.')
    }
    return String(result.stdout).split('\0').filter(Boolean)
  }

  function exists(root: string, file: string): boolean {
    if (options.exists) {
      return options.exists(file)
    }
    try {
      return lstatSync(path.join(root, file)).isFile()
    } catch {
      return false
    }
  }

  function readRegularImageDigest(absolute: string): string | undefined {
    try {
      const stat = lstatSync(absolute)
      if (stat.isFile() && !stat.isSymbolicLink()) {
        return sha256Hex(readFileSync(absolute))
      }
    } catch {
      // Unreadable or missing path falls back to uncached inspection.
    }
    return undefined
  }

  function openImageCache(
    root: string,
  ): { fingerprint: string; entries: Set<string> } | undefined {
    if (
      options.fix ||
      options.optimize ||
      options.listFiles ||
      isOptimizationCacheDisabled()
    ) {
      return undefined
    }
    const fingerprint = imageCacheFingerprint(root)
    return {
      fingerprint,
      entries: loadOptimizationCache(root, IMAGE_OPT_CACHE_REL, fingerprint),
    }
  }

  function classifyImageResult(
    relative: string,
    result: ImageOptimizationResult,
    failures: string[],
    unsafe: string[],
  ): boolean {
    if (result.status === 'unchanged' && result.target !== undefined) {
      failures.push(relative)
      return false
    }
    if (result.status === 'unsafe') {
      unsafe.push(relative)
      return false
    }
    return result.status === 'unchanged'
  }

  async function inspectImages(
    root: string,
    imagePaths: readonly string[],
    ignores: readonly ImageIgnore[],
  ): Promise<{ failures: string[]; unsafe: string[]; error: boolean }> {
    const ignored = new Set(ignores.map(entry => entry.path))
    const failures: string[] = []
    const unsafe: string[] = []
    const cache = openImageCache(root)
    let cacheDirty = false
    const optimize = options.optimize ?? optimizeImageAsset

    for (const relative of imagePaths) {
      if (ignored.has(relative)) {
        continue
      }
      const absolute = path.join(root, relative)
      const digest = cache ? readRegularImageDigest(absolute) : undefined
      if (cache && digest && cache.entries.has(digest)) {
        continue
      }
      try {
        const result = await optimize(absolute, { fix: options.fix, cwd: root })
        if (
          classifyImageResult(relative, result, failures, unsafe) &&
          cache &&
          digest
        ) {
          cache.entries.add(digest)
          cacheDirty = true
        }
      } catch (error) {
        const detail = (
          error instanceof Error ? error.message : String(error)
        ).slice(0, 300)
        log(`${relative}: ${detail}`)
        return { failures: [], unsafe: [], error: true }
      }
    }
    if (cache && cacheDirty) {
      saveOptimizationCache(
        root,
        IMAGE_OPT_CACHE_REL,
        cache.fingerprint,
        cache.entries,
      )
    }
    return { failures, unsafe, error: false }
  }

  const root = path.resolve(
    options.root ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..'),
  )
  const log = options.log ?? (message => console.error(message))
  const readConfig = options.readConfig ?? (file => readFileSync(file, 'utf8'))
  let relativeImages: string[]
  let allImages: string[]
  let config: ImageOptimizationConfig
  try {
    const files = trackedFiles(root)
    allImages = imageAssetPaths(files)
    relativeImages = files.filter(file =>
      RASTER_EXTENSIONS.has(path.extname(file).toLowerCase()),
    )
    config = parseImageOptimizationConfig(
      readConfig(path.join(root, IMAGE_OPTIMIZATION_CONFIG)),
    )
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    return 1
  }
  const stale = validateImageIgnores(config.ignores, allImages, file =>
    exists(root, file),
  )
  if (stale.length > 0) {
    for (const message of stale) {
      log(message)
    }
    return 1
  }
  const inspected = await inspectImages(root, relativeImages, config.ignores)
  if (inspected.error) {
    return 1
  }
  const failures = inspected.failures
  if (failures.length > 0) {
    log(
      `Safe image optimizations available for: ${failures.join(', ')}. Run pnpm lint:fix or add a justified path to ${IMAGE_OPTIMIZATION_CONFIG}.`,
    )
    return 1
  }
  if (inspected.unsafe.length > 0) {
    log(
      `No visually safe smaller encoding exists for: ${inspected.unsafe.join(', ')}. Add a specific reason to ${IMAGE_OPTIMIZATION_CONFIG} to record each exception.`,
    )
    return 1
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Check or safely optimize tracked raster image assets against Vowen visual-safety thresholds',
  help: 'Usage: node scripts/quality/image/optim/run.mts [--fix] [--json]',
  json: 'result',
  intents: ['lint raster images', 'optimize repo images'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main({ fix: process.argv.includes('--fix') }), SCRIPT_META)
}
