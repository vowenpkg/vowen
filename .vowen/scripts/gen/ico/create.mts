#!/usr/bin/env node
/*
 * @file Create and inspect multi-resolution `.ico` files (such as `favicon.ico`)
 *   using `@simbo/ico`, `@resvg/resvg-wasm`, `sharp`, and best-effort `oxipng`
 *   frame optimization. Usage:
 *   node .vowen/scripts/gen/ico/create.mts <source...> [--out <file.ico>] [--sizes <16,32,48>] [--no-optimize]
 *   node .vowen/scripts/gen/ico/create.mts --inspect <file.ico>
 */

import { packIco, readIco } from '@simbo/ico'
import { initWasm, Resvg } from '@resvg/resvg-wasm'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import sharp from 'sharp'

import { errorMessage } from '../../errors/message.mts'
import { ensureTool } from '../../external-tools/manager.mts'
import { safeDeleteSync } from '../../fs/safe.mts'
import { spawnSync } from '../../process/child-process.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { defaultCommandExists } from '../../setup/ecosystems.mts'

export const DEFAULT_ICO_SIZES = [16, 32, 48] as const
export const MAX_ICO_DIMENSION = 256

export interface IcoFrameSummary {
  readonly width: number
  readonly height: number
  readonly bitsPerPixel: number
  readonly format: 'bmp' | 'png'
  readonly bytes: number
}

export type PngOptimizer = (png: Uint8Array) => Promise<Uint8Array> | Uint8Array

export interface CreateIcoOptions {
  readonly sources: readonly string[]
  readonly sizes?: readonly number[] | undefined
  readonly optimize?: boolean | undefined
  readonly optimizePng?: PngOptimizer | undefined
}

export interface CreateIcoFileOptions extends CreateIcoOptions {
  readonly outPath: string
}

export interface IcoCliArgs {
  readonly mode: 'create' | 'inspect'
  readonly sources: readonly string[]
  readonly outPath?: string | undefined
  readonly sizes: readonly number[]
  readonly optimize: boolean
}

let resvgInitPromise: Promise<void> | undefined
let oxipngBinaryPromise: Promise<string | undefined> | undefined

export function ensureResvgInitialized(): Promise<void> {
  resvgInitPromise ??= (async () => {
    const wasmPath = new URL(
      import.meta.resolve('@resvg/resvg-wasm/index_bg.wasm'),
    )
    await initWasm(await readFile(wasmPath))
  })()
  return resvgInitPromise
}

export function resetIcoToolCaches(): void {
  oxipngBinaryPromise = undefined
}

export function resolveOxipngBinary(deps?: {
  ensureTool?: typeof ensureTool | undefined
  commandExists?: typeof defaultCommandExists | undefined
}): Promise<string | undefined> {
  const probe = async (): Promise<string | undefined> => {
    try {
      const ensured = await (deps?.ensureTool ?? ensureTool)('oxipng')
      if (ensured.available && ensured.binPath) {
        return ensured.binPath
      }
      if ((deps?.commandExists ?? defaultCommandExists)('oxipng')) {
        return 'oxipng'
      }
    } catch {
      // Oxipng is best-effort; fall back to unoptimized PNG frames cleanly.
    }
    return undefined
  }
  if (deps) {
    return probe()
  }
  oxipngBinaryPromise ??= probe()
  return oxipngBinaryPromise
}

export function assertIcoDimension(size: number): void {
  if (!Number.isInteger(size) || size < 1 || size > MAX_ICO_DIMENSION) {
    throw new Error(
      `Invalid ICO frame size ${String(size)}. Expected an integer between 1 and ${MAX_ICO_DIMENSION}.`,
    )
  }
}

export function parseIcoSizes(value: string): readonly number[] {
  const parts = value
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    throw new Error(
      'Expected at least one comma-separated ICO size (e.g. "16,32,48").',
    )
  }
  const seen = new Set<number>()
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i]!
    if (!/^\d+$/u.test(raw)) {
      throw new Error(
        `Invalid ICO size "${raw}". Expected a positive integer up to ${MAX_ICO_DIMENSION}.`,
      )
    }
    const parsed = Number.parseInt(raw, 10)
    assertIcoDimension(parsed)
    seen.add(parsed)
  }
  return [...seen].toSorted((a, b) => a - b)
}

export function assertRegularFile(filePath: string): void {
  let stats
  try {
    stats = lstatSync(filePath)
  } catch {
    throw new Error(`Input file does not exist: ${filePath}`)
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`Expected a regular non-symlink file: ${filePath}`)
  }
}

export async function renderSvgToPngFrame(
  svg: Buffer | string,
  size: number,
): Promise<Uint8Array> {
  assertIcoDimension(size)
  await ensureResvgInitialized()
  const rendered = new Resvg(svg, {
    fitTo: { mode: 'width', value: size },
  })
    .render()
    .asPng()
  const meta = await sharp(rendered).metadata()
  if (meta.width === size && meta.height === size) {
    return rendered
  }
  return await sharp(rendered)
    .resize(size, size, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

export async function renderRasterToPngFrame(
  input: Buffer | string,
  size: number,
): Promise<Uint8Array> {
  assertIcoDimension(size)
  return await sharp(input)
    .resize(size, size, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

export async function optimizePngFrameWithOxipng(
  png: Uint8Array,
  deps?: {
    resolveBinary?: (() => Promise<string | undefined>) | undefined
    run?: typeof spawnSync | undefined
  },
): Promise<Uint8Array> {
  const binary = await (deps?.resolveBinary ?? resolveOxipngBinary)()
  if (!binary) {
    return png
  }
  const stage = mkdtempSync(path.join(process.cwd(), '.vowen-ico-opt-'))
  try {
    const inputPath = path.join(stage, 'in.png')
    const outputPath = path.join(stage, 'out.png')
    writeFileSync(inputPath, png)
    const res = (deps?.run ?? spawnSync)(
      binary,
      ['-o', '4', '--strip', 'safe', '--out', outputPath, inputPath],
      { cwd: stage, stdio: 'pipe', timeout: 30_000 },
    )
    if (res.status !== 0 || res.error) {
      return png
    }
    const optimized = readFileSync(outputPath)
    return optimized.byteLength < png.byteLength ? optimized : png
  } catch {
    return png
  } finally {
    safeDeleteSync(stage)
  }
}

export function summarizeIcoFrames(
  ico: Uint8Array,
): readonly IcoFrameSummary[] {
  const frames = readIco(ico)
  const summaries: IcoFrameSummary[] = []
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]!
    summaries.push({
      width: frame.width,
      height: frame.height,
      bitsPerPixel: frame.bitsPerPixel,
      format: frame.format,
      bytes: frame.data.byteLength,
    })
  }
  return summaries
}

export async function createIcoBuffer(options: CreateIcoOptions): Promise<{
  ico: Uint8Array
  frames: readonly IcoFrameSummary[]
}> {
  const { sources } = options
  if (sources.length === 0) {
    throw new Error('Expected at least one source image to create an ICO.')
  }
  const sizes = options.sizes ?? DEFAULT_ICO_SIZES
  for (let i = 0; i < sizes.length; i += 1) {
    assertIcoDimension(sizes[i]!)
  }

  let pngFrames: Uint8Array[] = []
  if (sources.length === 1) {
    const source = sources[0]!
    assertRegularFile(source)
    const ext = path.extname(source).toLowerCase()
    const input = readFileSync(source)
    for (let i = 0; i < sizes.length; i += 1) {
      const size = sizes[i]!
      const frame =
        ext === '.svg'
          ? await renderSvgToPngFrame(input, size)
          : await renderRasterToPngFrame(input, size)
      pngFrames.push(frame)
    }
  } else {
    for (let i = 0; i < sources.length; i += 1) {
      const source = sources[i]!
      assertRegularFile(source)
      if (path.extname(source).toLowerCase() !== '.png') {
        throw new Error(
          `Multi-source ICO packing requires .png files, got: ${source}`,
        )
      }
      pngFrames.push(readFileSync(source))
    }
  }

  if (options.optimize !== false) {
    const optimizer = options.optimizePng ?? optimizePngFrameWithOxipng
    const optimizedFrames: Uint8Array[] = []
    for (let i = 0; i < pngFrames.length; i += 1) {
      optimizedFrames.push(await optimizer(pngFrames[i]!))
    }
    pngFrames = optimizedFrames
  }

  const ico = packIco(pngFrames)
  return {
    ico,
    frames: summarizeIcoFrames(ico),
  }
}

export async function createIcoFile(options: CreateIcoFileOptions): Promise<{
  outPath: string
  bytes: number
  frames: readonly IcoFrameSummary[]
}> {
  const resolvedOut = path.resolve(options.outPath)
  const parent = path.dirname(resolvedOut)
  mkdirSync(parent, { recursive: true })
  const { ico, frames } = await createIcoBuffer(options)
  const stage = mkdtempSync(path.join(parent, '.vowen-ico-'))
  try {
    const stagedFile = path.join(stage, path.basename(resolvedOut))
    writeFileSync(stagedFile, ico)
    renameSync(stagedFile, resolvedOut)
    return {
      outPath: resolvedOut,
      bytes: ico.byteLength,
      frames,
    }
  } finally {
    safeDeleteSync(stage)
  }
}

export function inspectIcoFile(filePath: string): readonly IcoFrameSummary[] {
  assertRegularFile(filePath)
  const bytes = readFileSync(filePath)
  return summarizeIcoFrames(bytes)
}

export function parseIcoArgs(argv: readonly string[]): IcoCliArgs {
  let mode: 'create' | 'inspect' = 'create'
  let outPath: string | undefined
  let sizes: readonly number[] = DEFAULT_ICO_SIZES
  let optimize = true
  const sources: string[] = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--json') {
      continue
    } else if (arg === '--inspect') {
      mode = 'inspect'
    } else if (arg === '--no-optimize') {
      optimize = false
    } else if (arg === '--out') {
      const value = argv[++i]
      if (!value) {
        throw new Error('--out requires a file path.')
      }
      outPath = value
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length)
      if (!value) {
        throw new Error('--out= requires a file path.')
      }
      outPath = value
    } else if (arg === '--sizes') {
      const value = argv[++i]
      if (!value) {
        throw new Error('--sizes requires a comma-separated list.')
      }
      sizes = parseIcoSizes(value)
    } else if (arg.startsWith('--sizes=')) {
      sizes = parseIcoSizes(arg.slice('--sizes='.length))
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`)
    } else {
      sources.push(arg)
    }
  }

  if (sources.length === 0) {
    throw new Error(
      'Usage: node .vowen/scripts/gen/ico/create.mts <source...> [--out <file.ico>] [--sizes <16,32,48>] [--no-optimize] | --inspect <file.ico>',
    )
  }

  if (mode === 'create' && !outPath) {
    outPath = path.join(path.dirname(path.resolve(sources[0]!)), 'favicon.ico')
  }

  return { mode, sources, outPath, sizes, optimize }
}

export async function main(
  argv: readonly string[] = getScriptArgs(),
  options: { readonly json?: boolean | undefined } = {},
): Promise<ScriptResult> {
  const json = options.json ?? isJsonRequested(process.argv.slice(2))
  try {
    const parsed = parseIcoArgs(argv)
    if (parsed.mode === 'inspect') {
      const file = parsed.sources[0]!
      const frames = inspectIcoFile(file)
      if (!json) {
        for (let i = 0; i < frames.length; i += 1) {
          const frame = frames[i]!
          writeScriptStdout(
            `${frame.width}x${frame.height} ${frame.bitsPerPixel}bpp ${frame.format} (${frame.bytes} B)\n`,
          )
        }
      }
      return { exitCode: 0, data: { file, frames } }
    }
    const result = await createIcoFile({
      sources: parsed.sources,
      outPath: parsed.outPath!,
      sizes: parsed.sizes,
      optimize: parsed.optimize,
    })
    if (!json) {
      const dimensions = result.frames
        .map(frame => `${frame.width}x${frame.height}`)
        .join(', ')
      writeScriptStdout(
        `Wrote ${result.outPath} (${result.bytes} B, ${result.frames.length} frames: ${dimensions})\n`,
      )
    }
    return { exitCode: 0, data: result }
  } catch (error) {
    return { exitCode: 1, error: errorMessage(error) }
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Create and inspect multi-resolution .ico files (such as favicon.ico) using @simbo/ico',
  help: `Usage:
  ico/create.mts <source...> [--out <file.ico>] [--sizes <16,32,48>] [--no-optimize]
  ico/create.mts --inspect <file.ico>

Options:
  --out <path>       Output .ico file path (defaults to favicon.ico beside source)
  --sizes <list>     Comma-separated pixel sizes (default "16,32,48")
  --no-optimize      Skip best-effort oxipng frame optimization
  --inspect          Inspect frames of an existing .ico file
  --json             Emit structured JSON output`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  void runMain(() => main(), SCRIPT_META)
}
