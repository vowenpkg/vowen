import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { safeDeleteSync } from '../../.vowen/scripts/fs/safe.mts'
import { optimizeJxlFile } from '../../.vowen/scripts/gen/jxl/optimize.mts'
import {
  imageAssetPaths,
  IMAGE_OPTIMIZATION_CONFIG,
  parseImageOptimizationConfig,
  validateImageIgnores,
} from '../../.vowen/scripts/gen/images/optimization-config.mts'
import type {
  ImageIgnore,
  ImageOptimizationConfig,
} from '../../.vowen/scripts/gen/images/optimization-config.mts'
import { spawnSync } from '../../.vowen/scripts/process/child-process.mts'
import {
  compareImageAppearance,
  imageSimilarityPasses,
} from '../../.vowen/scripts/gen/images/appearance.mts'

export const RASTER_QUALITY_TARGETS = [70, 75, 80, 85, 90, 95, 100] as const
export const RASTER_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.jxl'])

export function assertRegularImageAsset(file: string): void {
  if (!RASTER_EXTENSIONS.has(path.extname(file).toLowerCase())) {
    throw new Error(`Unsupported image asset: ${file}`)
  }
  const sourceStat = lstatSync(file)
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error(`Expected a regular image asset: ${file}`)
  }
}

export type RasterRunner = (
  args: readonly string[],
  cwd: string,
) => {
  readonly status: number | null
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
  readonly error?: Error | undefined
}

export interface ImageOptimizationResult {
  readonly path: string
  readonly status: 'optimized' | 'unchanged' | 'unsafe'
  readonly beforeBytes: number
  readonly afterBytes: number
  readonly target?: number | undefined
}

export async function optimizeImageAsset(
  file: string,
  options: {
    fix?: boolean | undefined
    targets?: readonly number[] | undefined
    compare?: typeof compareImageAppearance | undefined
    run?: RasterRunner | undefined
    tempDirectory?: string | undefined
    cwd?: string | undefined
    replace?: (candidate: string, source: string) => void
    size?: (file: string) => number
    optimizeJxl?: typeof optimizeJxlFile
  } = {},
): Promise<ImageOptimizationResult> {
  if (path.extname(file).toLowerCase() === '.jxl') {
    const result = await (options.optimizeJxl ?? optimizeJxlFile)(file, {
      fix: options.fix,
    })
    return { path: file, ...result }
  }

  async function candidateAtTarget(
    target: number,
    source: string,
    stage: string,
    cwd: string,
    runner: RasterRunner,
    beforeBytes: number,
    onUnsafeCandidate: () => void,
  ): Promise<{ candidate: string; afterBytes: number } | undefined> {
    const candidate = path.join(
      stage,
      `candidate-${target}${path.extname(source).toLowerCase()}`,
    )
    const result = runner(
      [source, '-o', candidate, '--target', String(target)],
      cwd,
    )
    if (result.status !== 0 || result.error) {
      const detail = String(result.stderr || result.error?.message || '').trim()
      throw new Error(
        `Slimdeer could not encode ${file} at quality ${target}: ${detail}`,
      )
    }
    const afterBytes = (options.size ?? (value => statSync(value).size))(
      candidate,
    )
    if (afterBytes >= beforeBytes) {
      return undefined
    }
    // Vowen's pixel and channel gate decides safety; Slimdeer's score only sets
    // an encoding target and is never treated as proof of unchanged appearance.
    const similarity = await (options.compare ?? compareImageAppearance)(
      source,
      candidate,
    )
    if (!imageSimilarityPasses(similarity)) {
      onUnsafeCandidate()
      return undefined
    }
    return { candidate, afterBytes }
  }

  const source = path.resolve(file)
  assertRegularImageAsset(source)
  const beforeBytes = (options.size ?? (value => statSync(value).size))(source)
  const parent = path.dirname(source)
  const stageParent = options.tempDirectory ?? parent
  const stage = mkdtempSync(path.join(stageParent, '.vowen-image-'))
  const cwd = options.cwd ?? process.cwd()
  const runner =
    options.run ??
    ((args, directory) =>
      spawnSync(
        process.execPath,
        [
          path.resolve(
            directory,
            'node_modules/oxlint-plugin-slimdeer/bin/slimdeer.js',
          ),
          ...args,
        ],
        { cwd: directory, stdio: 'pipe', timeout: 120_000 },
      ))
  try {
    const targets = options.targets ?? RASTER_QUALITY_TARGETS
    let unsafeSmallerCandidate = false
    for (const target of targets) {
      const safeCandidate = await candidateAtTarget(
        target,
        source,
        stage,
        cwd,
        runner,
        beforeBytes,
        () => {
          unsafeSmallerCandidate = true
        },
      )
      if (!safeCandidate) {
        continue
      }
      if (options.fix) {
        const replace = options.replace ?? renameSync
        replace(safeCandidate.candidate, source)
      }
      return {
        path: file,
        status: options.fix ? 'optimized' : 'unchanged',
        beforeBytes,
        afterBytes: safeCandidate.afterBytes,
        target,
      }
    }
    return {
      path: file,
      status: unsafeSmallerCandidate ? 'unsafe' : 'unchanged',
      beforeBytes,
      afterBytes: beforeBytes,
    }
  } finally {
    safeDeleteSync(stage, { allowedDirs: [stageParent] })
  }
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
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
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

  async function inspectImages(
    root: string,
    imagePaths: readonly string[],
    ignores: readonly ImageIgnore[],
  ): Promise<{ failures: string[]; unsafe: string[]; error: boolean }> {
    const ignored = new Set(ignores.map(entry => entry.path))
    const failures: string[] = []
    const unsafe: string[] = []
    for (const relative of imagePaths) {
      if (ignored.has(relative)) {
        continue
      }
      try {
        const result = await (options.optimize ?? optimizeImageAsset)(
          path.join(root, relative),
          { fix: options.fix, cwd: root },
        )
        if (result.status === 'unchanged' && result.target !== undefined) {
          failures.push(relative)
        }
        if (result.status === 'unsafe') {
          unsafe.push(relative)
        }
      } catch (error) {
        const detail = (
          error instanceof Error ? error.message : String(error)
        ).slice(0, 300)
        log(`${relative}: ${detail}`)
        return { failures: [], unsafe: [], error: true }
      }
    }
    return { failures, unsafe, error: false }
  }

  const root = path.resolve(
    options.root ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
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

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  void main({ fix: process.argv.includes('--fix') }).then(code => {
    process.exitCode = code
  })
}
