import process from 'node:process'

import {
  compareImageAppearance,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
  PIXEL_DIFFERENCE_THRESHOLD,
} from '../../.vowen/scripts/gen/images/appearance.mts'

export {
  compareImageAppearance,
  compareRgbaAppearance,
  compareSvgAppearance,
  decodeImage,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
  PIXEL_DIFFERENCE_THRESHOLD,
  renderSvgToRgba,
} from '../../.vowen/scripts/gen/images/appearance.mts'
export type {
  ImageSimilarity,
  RawImage,
} from '../../.vowen/scripts/gen/images/appearance.mts'

export async function main(
  args: readonly string[] = process.argv.slice(2),
  options: {
    compare?: typeof compareImageAppearance | undefined
    log?: ((message: string) => void) | undefined
  } = {},
): Promise<number> {
  const log = options.log ?? (message => console.log(message))
  if (args.length !== 2) {
    log(
      'Usage: node scripts/quality/compare-image-appearance.mts <reference> <candidate>',
    )
    return 2
  }
  try {
    const result = await (options.compare ?? compareImageAppearance)(
      args[0]!,
      args[1]!,
    )
    log(
      `SSIM: RGB ${result.rgb.toFixed(6)}, alpha ${result.alpha.toFixed(6)}; ` +
        `pixel differences above ${PIXEL_DIFFERENCE_THRESHOLD.toFixed(2)}: ${result.pixelDiffs} ` +
        `(SSIM minimum ${IMAGE_SIMILARITY_FLOOR.toFixed(2)}; ${imageSimilarityPasses(result) ? 'pass' : 'review required'})`,
    )
    return imageSimilarityPasses(result) ? 0 : 1
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (
  process.argv[1] &&
  process.argv[1].endsWith('compare-image-appearance.mts')
) {
  void main().then(code => {
    process.exitCode = code
  })
}
