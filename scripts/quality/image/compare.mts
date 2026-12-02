import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  compareImageAppearance,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
  PIXEL_DIFFERENCE_THRESHOLD,
  svgAppearancePasses,
} from '../../../.vowen/scripts/gen/images/appearance.mts'

export {
  captureSvgFrames,
  compareExactRgbaAppearance,
  compareImageAppearance,
  compareRgbaAppearance,
  compareSvgAppearance,
  countExactRgbaDiffs,
  decodeImage,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
  isAnimatedSvg,
  materializeSvgFrameAtTime,
  PIXEL_DIFFERENCE_THRESHOLD,
  renderSvgToRgba,
  sampleSvgAnimationTimes,
  svgAppearancePasses,
} from '../../../.vowen/scripts/gen/images/appearance.mts'
export type {
  CapturedSvgFrame,
  ImageSimilarity,
  RawImage,
  SvgAppearanceResult,
} from '../../../.vowen/scripts/gen/images/appearance.mts'

export async function main(
  args: readonly string[] = process.argv.slice(2),
  options: {
    compare?: typeof compareImageAppearance | undefined
    log?: ((message: string) => void) | undefined
  } = {},
): Promise<number> {
  const log = options.log ?? (message => console.log(message))
  if (args.length !== 2) {
    log('Usage: node scripts/quality/image/compare.mts <reference> <candidate>')
    return 2
  }
  try {
    const result = await (options.compare ?? compareImageAppearance)(
      args[0]!,
      args[1]!,
    )
    const isSvgResult = 'exactRgbaEqual' in result
    const passed = isSvgResult
      ? svgAppearancePasses(result)
      : imageSimilarityPasses(result)
    if (isSvgResult) {
      log(
        `SVG exact RGBA (${result.framesCompared} frame(s)): ` +
          `exact=${result.exactRgbaEqual}, BlazeDiff pixel diffs (threshold 0.00): ${result.pixelDiffs}, ` +
          `SSIM RGB ${result.rgb.toFixed(6)}, alpha ${result.alpha.toFixed(6)} ` +
          `(${passed ? 'pass' : 'review required'})`,
      )
    } else {
      log(
        `SSIM: RGB ${result.rgb.toFixed(6)}, alpha ${result.alpha.toFixed(6)}; ` +
          `pixel differences above ${PIXEL_DIFFERENCE_THRESHOLD.toFixed(2)}: ${result.pixelDiffs} ` +
          `(SSIM minimum ${IMAGE_SIMILARITY_FLOOR.toFixed(2)}; ${passed ? 'pass' : 'review required'})`,
      )
    }
    return passed ? 0 : 1
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  void main().then(code => {
    process.exitCode = code
  })
}
