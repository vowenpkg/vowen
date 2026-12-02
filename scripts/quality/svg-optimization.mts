import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { spawnSync } from '../../.vowen/scripts/process/child-process.mts'
import {
  imageAssetPaths,
  IMAGE_OPTIMIZATION_CONFIG,
  parseImageOptimizationConfig,
  validateImageIgnores,
} from '../../.vowen/scripts/gen/images/optimization-config.mts'
import {
  isSvgOptimized,
  optimiseSvg,
} from '../../.vowen/scripts/gen/svg/optimize.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)

export function svgPathsFromFileList(
  files: readonly string[],
  ignored: readonly string[] = [],
): string[] {
  const ignoredPaths = new Set(ignored)
  return files.filter(
    file =>
      /\.svg$/iu.test(file) &&
      !file.replaceAll('\\', '/').startsWith('test/snapshots/termless/') &&
      !ignoredPaths.has(file.replaceAll('\\', '/')),
  )
}

export function svgIgnorePathsFromConfig(
  source: string,
  allImagePaths: readonly string[],
  exists: (file: string) => boolean,
): string[] {
  const config = parseImageOptimizationConfig(source)
  const stale = validateImageIgnores(config.ignores, allImagePaths, exists)
  if (stale.length > 0) {
    throw new Error(stale.join('\n'))
  }
  return config.ignores
    .map(entry => entry.path)
    .filter(file => /\.svg$/iu.test(file))
}

export async function findUnoptimizedSvgPaths(
  files: readonly string[],
  readSvg: (file: string) => string = file => readFileSync(file, 'utf8'),
  check: (svg: string) => boolean | Promise<boolean> = isSvgOptimized,
): Promise<string[]> {
  const failures: string[] = []
  for (const file of files) {
    let optimized = false
    try {
      optimized = await check(readSvg(file))
    } catch {
      optimized = false
    }
    if (!optimized) {
      failures.push(file)
    }
  }
  return failures
}

export async function optimizeSvgPaths(
  files: readonly string[],
  readSvg: (file: string) => string,
  writeSvg: (file: string, svg: string) => void,
  optimize: (svg: string) => string | Promise<string> = optimiseSvg,
): Promise<string[]> {
  const changed: string[] = []
  for (const file of files) {
    const source = readSvg(file)
    let output: string
    try {
      output = await optimize(source)
    } catch (error) {
      throw new Error(
        `Could not safely optimize SVG ${file}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (output.trimEnd() !== source.trimEnd()) {
      writeSvg(file, output)
      changed.push(file)
    }
  }
  return changed
}

export async function main(
  options: {
    root?: string | undefined
    listFiles?: ((root: string) => string[]) | undefined
    readSvg?: ((file: string) => string) | undefined
    writeSvg?: ((file: string, svg: string) => void) | undefined
    optimize?: ((svg: string) => string | Promise<string>) | undefined
    readConfig?: ((file: string) => string) | undefined
    exists?: ((file: string) => boolean) | undefined
    fix?: boolean | undefined
    check?: ((svg: string) => boolean | Promise<boolean>) | undefined
    log?: ((message: string) => void) | undefined
  } = {},
): Promise<number> {
  const config = { __proto__: null, ...options } as typeof options
  const root = config.root ?? REPO_ROOT
  const runGit =
    config.listFiles ??
    (cwd => {
      const result = spawnSync(
        'git',
        ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
        { cwd, stdio: 'pipe' },
      )
      if (result.status !== 0) {
        throw new Error('Could not list repository files for SVG lint.')
      }
      return String(result.stdout).split('\0').filter(Boolean)
    })
  const readSvg = config.readSvg ?? (file => readFileSync(file, 'utf8'))
  const writeSvg = config.writeSvg ?? ((file, svg) => writeFileSync(file, svg))
  const log = config.log ?? (message => console.error(message))
  const readConfig = config.readConfig ?? (file => readFileSync(file, 'utf8'))
  const files = runGit(root)
  let ignoredSvgPaths: string[]
  try {
    const exists =
      config.exists ??
      (file => {
        try {
          return lstatSync(path.join(root, file)).isFile()
        } catch {
          return false
        }
      })
    ignoredSvgPaths = svgIgnorePathsFromConfig(
      readConfig(path.join(root, IMAGE_OPTIMIZATION_CONFIG)),
      imageAssetPaths(files),
      exists,
    )
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    return 1
  }
  const paths = svgPathsFromFileList(files, ignoredSvgPaths)
  const absolutePaths = paths.map(file => path.join(root, file))
  if (config.fix) {
    try {
      await optimizeSvgPaths(absolutePaths, readSvg, writeSvg, config.optimize)
    } catch (error) {
      log(
        `${error instanceof Error ? error.message : String(error)} Add a specific reason to ${IMAGE_OPTIMIZATION_CONFIG} if this SVG cannot be safely optimized.`,
      )
      return 1
    }
    return 0
  }
  const failures = await findUnoptimizedSvgPaths(
    absolutePaths,
    readSvg,
    config.check,
  )
  if (failures.length === 0) {
    return 0
  }
  log(
    `Optimize these SVG files with Vowen's SVGO pass: ${failures.join(', ')}. ` +
      `Run pnpm lint:fix, or add a specific reason for unsafe SVGs to ${IMAGE_OPTIMIZATION_CONFIG}.`,
  )
  return 1
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  void main({ fix: process.argv.includes('--fix') }).then(code => {
    process.exitCode = code
  })
}
