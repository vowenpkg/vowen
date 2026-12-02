import { readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import ssim from '@blazediff/ssim/ssim'
import { diff, initBlazediff } from '@blazediff/core-wasm'
import { initWasm, Resvg } from '@resvg/resvg-wasm'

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

let jxlDecoderPromise:
  | Promise<typeof import('@jsquash/jxl/decode.js')>
  | undefined

async function jxlDecoder(): Promise<typeof import('@jsquash/jxl/decode.js')> {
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

export async function compareSvgAppearance(
  reference: string,
  candidate: string,
): Promise<ImageSimilarity> {
  return compareRgbaAppearance(
    renderSvgToRgba(reference),
    renderSvgToRgba(candidate),
  )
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
  decode: typeof decodeImage = decodeImage,
): Promise<ImageSimilarity> {
  const [left, right] = await Promise.all([
    decode(reference),
    decode(candidate),
  ])
  return compareRgbaAppearance(left, right)
}
