#!/usr/bin/env node
/*
 * @file Recompress JPEG XL assets losslessly with the pinned cjxl minimum.
 *   The original stays untouched unless the new file is smaller. `cjxl` is
 *   OS-installed, so this script downloads nothing and sends no image data
 *   anywhere. Usage: node .vowen/scripts/gen/jxl/optimize.mts file.jxl,
 *   --dir assets/, or --check.
 */

import { lstatSync, mkdtempSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from '../../globs/match.mts'
import { safeDeleteSync } from '../../fs/safe.mts'
import { spawnSync } from '../../process/child-process.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  compareImageAppearance,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
} from '../images/appearance.mts'

import type { SpawnSyncReturns } from 'node:child_process'

export const meta = {
  describe: 'Recompress JPEG XL assets losslessly with the pinned cjxl minimum.',
  help: 'Usage: node .vowen/scripts/gen/jxl/optimize.mts <file.jxl|--dir assets/|--check>',
  json: false,
} as const

export const MINIMUM_CJXL_VERSION = '0.13.0'
export const CJXL_EFFORT = '9'

export interface CjxlResult {
  readonly status: number | null
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
  readonly error?: Error | undefined
}

export type CjxlRunner = (
  command: string,
  args: readonly string[],
) => CjxlResult

function runCjxl(
  command: string,
  args: readonly string[],
): SpawnSyncReturns<string> {
  return spawnSync(command, args, { stdio: 'pipe' })
}

export function parseCjxlVersion(output: string): string {
  const match = /\bcjxl\s+v?(\d+\.\d+\.\d+)(?:\s|$)/iu.exec(output)
  if (!match) {
    throw new Error('Could not read the cjxl version from its version output.')
  }
  return match[1]!
}

export function supportsCjxlVersion(
  version: string,
  minimum = MINIMUM_CJXL_VERSION,
): boolean {
  const parse = (value: string): number[] | undefined => {
    if (!/^\d+\.\d+\.\d+$/u.test(value)) {
      return undefined
    }
    return value.split('.').map(Number)
  }
  const actual = parse(version)
  const required = parse(minimum)
  if (!actual || !required) {
    return false
  }
  for (let index = 0; index < 3; index += 1) {
    if (actual[index]! !== required[index]!) {
      return actual[index]! > required[index]!
    }
  }
  return true
}

export function checkCjxl(run: CjxlRunner = runCjxl): string {
  const result = run('cjxl', ['--version'])
  if (result.status !== 0 || result.error) {
    throw new Error(
      `Could not run cjxl. Install JPEG XL tools v${MINIMUM_CJXL_VERSION} or newer.`,
    )
  }
  const version = parseCjxlVersion(`${result.stdout}\n${result.stderr}`)
  if (!supportsCjxlVersion(version)) {
    throw new Error(
      `cjxl ${version} is too old. Install JPEG XL tools v${MINIMUM_CJXL_VERSION} or newer.`,
    )
  }
  return version
}

export async function optimizeJxlFile(
  file: string,
  options: {
    run?: CjxlRunner | undefined
    compare?: typeof compareImageAppearance | undefined
    fix?: boolean | undefined
  } = {},
): Promise<{
  status: 'optimized' | 'unchanged' | 'unsafe'
  beforeBytes: number
  afterBytes: number
}> {
  if (path.extname(file).toLowerCase() !== '.jxl') {
    throw new Error(`Expected a .jxl file: ${file}`)
  }
  const input = lstatSync(file)
  if (!input.isFile() || input.isSymbolicLink()) {
    throw new Error(`Expected a regular JPEG XL file: ${file}`)
  }

  const run = options.run ?? runCjxl
  checkCjxl(run)

  const parent = path.dirname(path.resolve(file))
  const stage = mkdtempSync(path.join(parent, '.vowen-jxl-'))
  try {
    const candidate = path.join(stage, 'optimized.jxl')
    const result = run('cjxl', [
      file,
      candidate,
      '--distance',
      '0',
      '--effort',
      CJXL_EFFORT,
      '--quiet',
    ])
    if (result.status !== 0 || result.error) {
      const detail = String(result.stderr || result.error?.message || '').trim()
      throw new Error(`cjxl failed to optimize ${file}: ${detail}`)
    }
    const beforeBytes = statSync(file).size
    const afterBytes = statSync(candidate).size
    if (afterBytes >= beforeBytes) {
      return { status: 'unchanged', beforeBytes, afterBytes }
    }
    // Keep the original until the smaller candidate passes color, alpha, and
    // localized pixel checks; a failed candidate is discarded with staging.
    const similarity = await (options.compare ?? compareImageAppearance)(
      file,
      candidate,
    )
    if (!imageSimilarityPasses(similarity)) {
      if (options.fix === false) {
        return { status: 'unsafe', beforeBytes, afterBytes }
      }
      throw new Error(
        `JPEG XL recompression changed appearance (RGB ${similarity.rgb.toFixed(6)}, alpha ${similarity.alpha.toFixed(6)}, ${similarity.pixelDiffs} changed pixels; minimum SSIM ${IMAGE_SIMILARITY_FLOOR.toFixed(2)}).`,
      )
    }
    if (options.fix !== false) {
      renameSync(candidate, file)
    }
    return { status: 'optimized', beforeBytes, afterBytes }
  } finally {
    safeDeleteSync(stage, { allowedDirs: [parent] })
  }
}

export async function main(
  args: readonly string[] = process.argv.slice(2),
  options: {
    run?: CjxlRunner | undefined
    optimize?:
      | ((file: string, run: CjxlRunner) => ReturnType<typeof optimizeJxlFile>)
      | undefined
    listFiles?: ((directory: string) => string[]) | undefined
    log?: ((message: string) => void) | undefined
  } = {},
): Promise<number> {
  const log = options.log ?? (message => console.log(message))
  const run = options.run ?? runCjxl
  if (args.length === 1 && args[0] === '--check') {
    try {
      log(`cjxl ${checkCjxl(run)} is available`)
      return 0
    } catch (error) {
      log(error instanceof Error ? error.message : String(error))
      return 1
    }
  }

  let files: string[]
  if (args.length === 2 && args[0] === '--dir') {
    const directory = path.resolve(args[1]!)
    const listFiles =
      options.listFiles ?? (root => globSync('**/*.jxl', { cwd: root }))
    files = listFiles(directory).map(file => path.resolve(directory, file))
  } else if (args.length === 1 && args[0] && !args[0]!.startsWith('--')) {
    files = [path.resolve(args[0]!)]
  } else {
    log(
      'Usage: node .vowen/scripts/gen/jxl/optimize.mts <file.jxl> | --dir <directory> | --check',
    )
    return 2
  }

  if (files.length === 0) {
    log('No JPEG XL files found.')
    return 0
  }
  try {
    const optimize =
      options.optimize ??
      ((file, runner) => optimizeJxlFile(file, { run: runner }))
    for (const file of files) {
      const result = await optimize(file, run)
      log(
        `${path.basename(file)}: ${result.beforeBytes} → ${result.afterBytes} bytes (${result.status})`,
      )
    }
    return 0
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    return 1
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Optimize JPEG XL (.jxl) images using cjxl with appearance-similarity verification',
  help: 'Usage: node .vowen/scripts/gen/jxl/optimize.mts <file.jxl> | --dir <directory> | --check [--json]',
  json: 'result',
  intents: ['optimize jxl images', 'compress jpeg xl files'],
}

if (isMainModule(import.meta.url)) {
  runMain(
    () => main(process.argv.slice(2).filter(arg => arg !== '--json')),
    SCRIPT_META,
  )
}
