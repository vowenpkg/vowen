import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isMainModule } from '../../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

import { spawnSync } from '../../../../.vowen/scripts/process/child-process.mts'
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

import type * as SvgOptimizeModule from '../../../../.vowen/scripts/gen/svg/optimize.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SVG_OPT_CACHE_REL = '.cache/vowen/svg-opt.json'

let svgOptimizeModule: Promise<typeof SvgOptimizeModule> | undefined

function loadSvgOptimize() {
  return (svgOptimizeModule ??=
    import('../../../../.vowen/scripts/gen/svg/optimize.mts'))
}

function svgCacheFingerprint(root: string): string {
  return [
    `svgo@${readInstalledPackageVersion(root, 'svgo')}`,
    `resvg@${readInstalledPackageVersion(root, '@resvg/resvg-wasm')}`,
    `blazediff@${readInstalledPackageVersion(root, '@blazediff/core-wasm')}`,
    'exact-rgba-v2',
  ].join('|')
}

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
  check?: (svg: string) => boolean | Promise<boolean>,
): Promise<string[]> {
  if (files.length === 0) {
    return []
  }
  const checker = check ?? (await loadSvgOptimize()).isSvgOptimized
  const results = await Promise.all(
    files.map(async file => {
      try {
        return (await checker(readSvg(file))) ? undefined : file
      } catch {
        return file
      }
    }),
  )
  return results.filter((file): file is string => file !== undefined)
}

export async function optimizeSvgPaths(
  files: readonly string[],
  readSvg: (file: string) => string,
  writeSvg: (file: string, svg: string) => void,
  optimize?: (svg: string) => string | Promise<string>,
): Promise<string[]> {
  if (files.length === 0) {
    return []
  }
  const runOptimize = optimize ?? (await loadSvgOptimize()).optimiseSvg
  const changed: string[] = []
  for (const file of files) {
    const source = readSvg(file)
    let output: string
    try {
      output = await runOptimize(source)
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

async function findUnoptimizedSvgPathsWithCache(
  root: string,
  absolutePaths: readonly string[],
  readSvg: (file: string) => string,
): Promise<string[]> {
  if (absolutePaths.length === 0) {
    return []
  }
  const fingerprint = svgCacheFingerprint(root)
  const cached = loadOptimizationCache(root, SVG_OPT_CACHE_REL, fingerprint)
  const contentByPath = new Map<string, { content: string; hash: string }>()
  const uncachedPaths: string[] = []
  for (const file of absolutePaths) {
    const content = readSvg(file)
    const hash = sha256Hex(content)
    if (!cached.has(hash)) {
      contentByPath.set(file, { content, hash })
      uncachedPaths.push(file)
    }
  }
  const failures = await findUnoptimizedSvgPaths(
    uncachedPaths,
    file => contentByPath.get(file)!.content,
  )
  if (uncachedPaths.length > 0) {
    const failedSet = new Set(failures)
    let dirty = false
    for (const file of uncachedPaths) {
      if (!failedSet.has(file)) {
        cached.add(contentByPath.get(file)!.hash)
        dirty = true
      }
    }
    if (dirty) {
      saveOptimizationCache(root, SVG_OPT_CACHE_REL, fingerprint, cached)
    }
  }
  return failures
}

function defaultGitSvgList(cwd: string): string[] {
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
    { cwd, stdio: 'pipe' },
  )
  if (result.status !== 0) {
    throw new Error('Could not list repository files for SVG lint.')
  }
  return String(result.stdout).split('\0').filter(Boolean)
}

function defaultFileExists(root: string, file: string): boolean {
  try {
    return lstatSync(path.join(root, file)).isFile()
  } catch {
    return false
  }
}

function shouldUseSvgCache(config: {
  check?: unknown
  readSvg?: unknown
  listFiles?: unknown
}): boolean {
  return (
    !config.check &&
    !config.readSvg &&
    !config.listFiles &&
    !isOptimizationCacheDisabled()
  )
}

async function runSvgFix(
  absolutePaths: readonly string[],
  readSvg: (file: string) => string,
  writeSvg: (file: string, svg: string) => void,
  optimize: ((svg: string) => string | Promise<string>) | undefined,
  log: (message: string) => void,
): Promise<number> {
  try {
    await optimizeSvgPaths(absolutePaths, readSvg, writeSvg, optimize)
    return 0
  } catch (error) {
    log(
      `${error instanceof Error ? error.message : String(error)} Add a specific reason to ${IMAGE_OPTIMIZATION_CONFIG} if this SVG cannot be safely optimized.`,
    )
    return 1
  }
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
  const readSvg = config.readSvg ?? (file => readFileSync(file, 'utf8'))
  const writeSvg = config.writeSvg ?? ((file, svg) => writeFileSync(file, svg))
  const log = config.log ?? (message => console.error(message))
  const readConfig = config.readConfig ?? (file => readFileSync(file, 'utf8'))
  const files = (config.listFiles ?? defaultGitSvgList)(root)
  const exists = config.exists ?? (file => defaultFileExists(root, file))
  let ignoredSvgPaths: string[]
  try {
    ignoredSvgPaths = svgIgnorePathsFromConfig(
      readConfig(path.join(root, IMAGE_OPTIMIZATION_CONFIG)),
      imageAssetPaths(files),
      exists,
    )
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    return 1
  }
  const absolutePaths = svgPathsFromFileList(files, ignoredSvgPaths).map(file =>
    path.join(root, file),
  )
  if (config.fix) {
    return runSvgFix(absolutePaths, readSvg, writeSvg, config.optimize, log)
  }
  const failures = shouldUseSvgCache(config)
    ? await findUnoptimizedSvgPathsWithCache(root, absolutePaths, readSvg)
    : await findUnoptimizedSvgPaths(absolutePaths, readSvg, config.check)
  if (failures.length === 0) {
    return 0
  }
  log(
    `Optimize these SVG files with Vowen's SVGO pass: ${failures.join(', ')}. ` +
      `Run pnpm lint:fix, or add a specific reason for unsafe SVGs to ${IMAGE_OPTIMIZATION_CONFIG}.`,
  )
  return 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Check or safely optimize tracked SVG assets with Vowen SVGO passes',
  help: 'Usage: node scripts/quality/image/optim/svg.mts [--fix] [--json]',
  json: 'result',
  intents: ['lint svg assets', 'optimize repo svgs'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main({ fix: process.argv.includes('--fix') }), SCRIPT_META)
}
