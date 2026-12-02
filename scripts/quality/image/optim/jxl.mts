import type * as JxlOptimizeModule from '../../../../.vowen/scripts/gen/jxl/optimize.mts'
import type { ImageOptimizationResult } from './shared.mts'

let jxlOptimizeModule: Promise<typeof JxlOptimizeModule> | undefined

function loadJxlOptimize() {
  return (jxlOptimizeModule ??=
    import('../../../../.vowen/scripts/gen/jxl/optimize.mts'))
}

export interface JxlOptimizeOptions {
  fix?: boolean | undefined
  optimizeJxl?: typeof JxlOptimizeModule.optimizeJxlFile
}

export async function optimizeJxlAsset(
  file: string,
  options: JxlOptimizeOptions = {},
): Promise<ImageOptimizationResult> {
  const runJxl =
    options.optimizeJxl ?? (await loadJxlOptimize()).optimizeJxlFile
  const result = await runJxl(file, {
    fix: options.fix,
  })
  return { path: file, ...result }
}
