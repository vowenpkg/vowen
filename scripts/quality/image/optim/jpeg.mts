import { findBestSlimdeerCandidate, withRasterStage } from './shared.mts'
import type {
  ImageOptimizationResult,
  RasterOptimizeOptions,
} from './shared.mts'

export function optimizeJpegAsset(
  file: string,
  options: RasterOptimizeOptions = {},
): Promise<ImageOptimizationResult> {
  return withRasterStage(file, options, async (ctx, targets, runner) => {
    const candidate = await findBestSlimdeerCandidate(targets, runner, ctx)
    return candidate ? [candidate] : []
  })
}
