import { readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import ssim from '@blazediff/ssim/ssim'
import { diff, initBlazediff } from '@blazediff/core-wasm'
import { initWasm, Resvg } from '@resvg/resvg-wasm'
import type * as JxlDecodeModule from '@jsquash/jxl/decode.js'

import {
  isAnimatedSvg,
  materializeSvgFrameAtTime,
  sampleSvgAnimationTimes,
} from './svg-frames.mts'

export {
  isAnimatedSvg,
  materializeSvgFrameAtTime,
  sampleSvgAnimationTimes,
} from './svg-frames.mts'

export const IMAGE_SIMILARITY_FLOOR = 0.99
export const PIXEL_DIFFERENCE_THRESHOLD = 0.05

export interface RawImage {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

export interface ImageSimilarity {
  readonly rgb: number
  readonly alpha: number
  readonly pixelDiffs: number
}

export interface SvgAppearanceResult extends ImageSimilarity {
  readonly exactRgbaEqual: boolean
  readonly exactPixelDiffs: number
  readonly framesCompared: number
  readonly failedFrameIndex?: number | undefined
  readonly failedFrameTimeMs?: number | undefined
}

export interface CapturedSvgFrame {
  readonly timeMs: number
  readonly image: RawImage
}

// Load the pinned WASM package from the local dependency tree; the comparison
// does not start a subprocess or make a network request.
const BLAZEDIFF_WASM = new URL(
  import.meta.resolve('@blazediff/core-wasm/wasm/blazediff_bg.wasm'),
)
await initBlazediff(await readFile(BLAZEDIFF_WASM))

const RESVG_WASM = new URL(
  import.meta.resolve('@resvg/resvg-wasm/index_bg.wasm'),
)
await initWasm(await readFile(RESVG_WASM))

let jxlDecoderPromise: Promise<typeof JxlDecodeModule> | undefined

async function jxlDecoder(): Promise<typeof JxlDecodeModule> {
  jxlDecoderPromise ??= (async () => {
    const decoder = await import('@jsquash/jxl/decode.js')
    const wasmPath = new URL(
      import.meta.resolve('@jsquash/jxl/codec/dec/jxl_dec.wasm'),
    )
    await decoder.init({ wasmBinary: await readFile(wasmPath) })
    return decoder
  })()
  return jxlDecoderPromise
}

/**
 * Compare each color channel and transparency independently with SSIM.
 * BlazeDiff converts RGBA to luminance before scoring, so treating ordinary RGB
 * as one image can hide equal-luminance color shifts. The minimum of the three
 * channel scores prevents that; alpha is scored separately. SSIM is a
 * perceptual signal, not a proof of invisibility; the shared 0.99 floor is a
 * conservative gate.
 */
export async function compareRgbaAppearance(
  reference: RawImage,
  candidate: RawImage,
): Promise<ImageSimilarity> {
  if (
    reference.width !== candidate.width ||
    reference.height !== candidate.height
  ) {
    throw new Error(
      `Image dimensions differ: ${reference.width}×${reference.height} and ${candidate.width}×${candidate.height}.`,
    )
  }
  const pixels = reference.width * reference.height
  if (
    reference.data.length !== pixels * 4 ||
    candidate.data.length !== pixels * 4
  ) {
    throw new Error('Image comparison requires tightly packed RGBA pixels.')
  }

  const referenceChannels = Array.from(
    { length: 3 },
    () => new Uint8Array(pixels * 4),
  )
  const candidateChannels = Array.from(
    { length: 3 },
    () => new Uint8Array(pixels * 4),
  )
  const referenceAlpha = new Uint8Array(pixels * 4)
  const candidateAlpha = new Uint8Array(pixels * 4)
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const offset = pixel * 4
    for (let channel = 0; channel < 3; channel += 1) {
      const referenceValue = reference.data[offset + channel]!
      const candidateValue = candidate.data[offset + channel]!
      // SSIM reduces RGBA to luminance. Replicate one source channel across RGB
      // so each call measures that channel alone and isoluminant hue shifts fail.
      for (let component = 0; component < 3; component += 1) {
        referenceChannels[channel]![offset + component] = referenceValue
        candidateChannels[channel]![offset + component] = candidateValue
      }
      referenceChannels[channel]![offset + 3] = 255
      candidateChannels[channel]![offset + 3] = 255
    }
    // Compare alpha as grayscale too; opaque alpha here prevents SSIM from
    // blending transparency into its luminance calculation.
    referenceAlpha.fill(reference.data[offset + 3]!, offset, offset + 3)
    candidateAlpha.fill(candidate.data[offset + 3]!, offset, offset + 3)
    referenceAlpha[offset + 3] = 255
    candidateAlpha[offset + 3] = 255
  }

  const score = (left: Uint8Array, right: Uint8Array): number => {
    const result = ssim(
      { data: left, width: reference.width, height: reference.height },
      { data: right, width: reference.width, height: reference.height },
    )
    if (result.kind !== 'compared') {
      throw new Error(
        'SSIM could not compare images with different dimensions.',
      )
    }
    return result.score
  }

  // The weakest channel controls the color score so a good average cannot hide
  // a large regression in one channel; alpha must pass the same floor as well.
  // BlazeDiff adds a localized pixel gate: count pixels whose normalized
  // difference exceeds 0.05, without suppressing antialiased edge changes.
  // Requiring zero such pixels catches small local changes SSIM can average out.
  const pixelDiff = await diff(reference, candidate, {
    threshold: PIXEL_DIFFERENCE_THRESHOLD,
    antialiasing: false,
  })
  if (pixelDiff.kind !== 'compared') {
    throw new Error(
      'BlazeDiff could not compare images with different dimensions.',
    )
  }

  return {
    rgb: Math.min(
      ...referenceChannels.map((channel, index) =>
        score(channel, candidateChannels[index]!),
      ),
    ),
    alpha: score(referenceAlpha, candidateAlpha),
    pixelDiffs: pixelDiff.count,
  }
}

export function imageSimilarityPasses(
  similarity: ImageSimilarity,
  floor = IMAGE_SIMILARITY_FLOOR,
): boolean {
  return (
    similarity.rgb >= floor &&
    similarity.alpha >= floor &&
    similarity.pixelDiffs === 0
  )
}

export function svgAppearancePasses(similarity: SvgAppearanceResult): boolean {
  return (
    similarity.exactRgbaEqual &&
    similarity.exactPixelDiffs === 0 &&
    similarity.pixelDiffs === 0 &&
    similarity.rgb === 1 &&
    similarity.alpha === 1
  )
}

export function countExactRgbaDiffs(
  reference: RawImage,
  candidate: RawImage,
): number {
  if (
    reference.width !== candidate.width ||
    reference.height !== candidate.height
  ) {
    throw new Error(
      `Image dimensions differ: ${reference.width}×${reference.height} and ${candidate.width}×${candidate.height}.`,
    )
  }
  const pixels = reference.width * reference.height
  if (
    reference.data.length !== pixels * 4 ||
    candidate.data.length !== pixels * 4
  ) {
    throw new Error('Image comparison requires tightly packed RGBA pixels.')
  }
  const left = Buffer.from(
    reference.data.buffer,
    reference.data.byteOffset,
    reference.data.byteLength,
  )
  const right = Buffer.from(
    candidate.data.buffer,
    candidate.data.byteOffset,
    candidate.data.byteLength,
  )
  if (left.equals(right)) {
    return 0
  }
  let diffs = 0
  for (let i = 0; i < reference.data.length; i += 4) {
    if (
      reference.data[i] !== candidate.data[i] ||
      reference.data[i + 1] !== candidate.data[i + 1] ||
      reference.data[i + 2] !== candidate.data[i + 2] ||
      reference.data[i + 3] !== candidate.data[i + 3]
    ) {
      diffs += 1
    }
  }
  return diffs
}

/**
 * Exact RGBA equality check backed by BlazeDiff (`threshold: 0`,
 * `antialiasing: false`) plus byte-exact RGBA verification. Any single-bit
 * channel delta fails equality; when any pixel differs, per-channel SSIM is
 * also computed for diagnostics.
 */
export async function compareExactRgbaAppearance(
  reference: RawImage,
  candidate: RawImage,
): Promise<Omit<SvgAppearanceResult, 'framesCompared'>> {
  const exactPixelDiffs = countExactRgbaDiffs(reference, candidate)
  const blaze = await diff(reference, candidate, {
    threshold: 0,
    antialiasing: false,
  })
  if (blaze.kind !== 'compared') {
    throw new Error(
      'BlazeDiff could not compare images with different dimensions.',
    )
  }
  if (exactPixelDiffs === 0 && blaze.count === 0) {
    return {
      rgb: 1,
      alpha: 1,
      pixelDiffs: 0,
      exactPixelDiffs: 0,
      exactRgbaEqual: true,
    }
  }
  const diagnostic = await compareRgbaAppearance(reference, candidate)
  return {
    rgb: diagnostic.rgb,
    alpha: diagnostic.alpha,
    pixelDiffs: Math.max(blaze.count, exactPixelDiffs),
    exactPixelDiffs,
    exactRgbaEqual: false,
  }
}

export function renderSvgToRgba(svg: string): RawImage {
  const renderer = new Resvg(svg, {
    dpi: 96,
    font: { loadSystemFonts: false },
  })
  try {
    const rendered = renderer.render()
    try {
      return {
        data: rendered.pixels.slice(),
        width: rendered.width,
        height: rendered.height,
      }
    } finally {
      rendered.free()
    }
  } finally {
    renderer.free()
  }
}

export function captureSvgFrames(
  svg: string,
  options: {
    readonly timesMs?: readonly number[] | undefined
    readonly renderFrame?:
      | ((svgAtTime: string, timeMs: number) => RawImage)
      | undefined
  } = {},
): CapturedSvgFrame[] {
  const render = options.renderFrame ?? (doc => renderSvgToRgba(doc))
  const times = options.timesMs ?? sampleSvgAnimationTimes(svg)
  if (!isAnimatedSvg(svg) && !options.timesMs) {
    return [{ timeMs: 0, image: render(svg, 0) }]
  }
  return times.map(timeMs => ({
    timeMs,
    image: render(materializeSvgFrameAtTime(svg, timeMs), timeMs),
  }))
}

export async function compareSvgAppearance(
  reference: string,
  candidate: string,
  options: {
    readonly timesMs?: readonly number[] | undefined
    readonly renderFrame?:
      | ((svgAtTime: string, timeMs: number) => RawImage)
      | undefined
  } = {},
): Promise<SvgAppearanceResult> {
  const animated = isAnimatedSvg(reference) || isAnimatedSvg(candidate)
  const times =
    options.timesMs ??
    (animated
      ? [
          ...new Set([
            ...sampleSvgAnimationTimes(reference),
            ...sampleSvgAnimationTimes(candidate),
          ]),
        ].toSorted((a, b) => a - b)
      : [0])
  const refFrames = captureSvgFrames(reference, {
    timesMs: times,
    renderFrame: options.renderFrame,
  })
  const candFrames = captureSvgFrames(candidate, {
    timesMs: times,
    renderFrame: options.renderFrame,
  })
  let minRgb = 1
  let minAlpha = 1
  let totalPixelDiffs = 0
  let totalExactDiffs = 0
  let exactRgbaEqual = true
  let failedFrameIndex: number | undefined
  let failedFrameTimeMs: number | undefined
  for (let i = 0; i < refFrames.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- deterministic frame-by-frame diff
    const frameResult = await compareExactRgbaAppearance(
      refFrames[i]!.image,
      candFrames[i]!.image,
    )
    minRgb = Math.min(minRgb, frameResult.rgb)
    minAlpha = Math.min(minAlpha, frameResult.alpha)
    totalPixelDiffs += frameResult.pixelDiffs
    totalExactDiffs += frameResult.exactPixelDiffs
    if (!frameResult.exactRgbaEqual) {
      exactRgbaEqual = false
      if (failedFrameIndex === undefined) {
        failedFrameIndex = i
        failedFrameTimeMs = refFrames[i]!.timeMs
      }
    }
  }
  return {
    rgb: minRgb,
    alpha: minAlpha,
    pixelDiffs: totalPixelDiffs,
    exactPixelDiffs: totalExactDiffs,
    exactRgbaEqual,
    framesCompared: refFrames.length,
    ...(failedFrameIndex !== undefined
      ? { failedFrameIndex, failedFrameTimeMs }
      : {}),
  }
}

export async function decodeImage(file: string): Promise<RawImage> {
  if (path.extname(file).toLowerCase() === '.jxl') {
    const decoder = await jxlDecoder()
    const bytes = await readFile(file)
    const image = await decoder.default(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    )
    return { data: image.data, width: image.width, height: image.height }
  }
  if (path.extname(file).toLowerCase() === '.svg') {
    return renderSvgToRgba(await readFile(file, 'utf8'))
  }
  const decoded = await sharp(file, {
    failOn: 'error',
    limitInputPixels: 100_000_000,
  })
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return {
    data: decoded.data,
    width: decoded.info.width,
    height: decoded.info.height,
  }
}

export async function compareImageAppearance(
  reference: string,
  candidate: string,
  decode?: typeof decodeImage | undefined,
): Promise<ImageSimilarity | SvgAppearanceResult> {
  if (
    !decode &&
    path.extname(reference).toLowerCase() === '.svg' &&
    path.extname(candidate).toLowerCase() === '.svg'
  ) {
    const [leftSvg, rightSvg] = await Promise.all([
      readFile(reference, 'utf8'),
      readFile(candidate, 'utf8'),
    ])
    return compareSvgAppearance(leftSvg, rightSvg)
  }
  const runDecode = decode ?? decodeImage
  const [left, right] = await Promise.all([
    runDecode(reference),
    runDecode(candidate),
  ])
  return compareRgbaAppearance(left, right)
}
