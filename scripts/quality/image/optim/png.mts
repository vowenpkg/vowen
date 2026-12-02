import { readFileSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '../../../../.vowen/scripts/process/child-process.mts'
import {
  findBestSlimdeerCandidate,
  loadAppearance,
  withRasterStage,
} from './shared.mts'
import type {
  CandidateContext,
  EvaluatedCandidate,
  ImageOptimizationResult,
  RasterOptimizeOptions,
  RasterRunner,
} from './shared.mts'

let oxipngBinaryPromise: Promise<string | undefined> | undefined

function resolveOxipngBinary(): Promise<string | undefined> {
  return (oxipngBinaryPromise ??= (async () => {
    try {
      const [{ ensureTool }, { defaultCommandExists }] = await Promise.all([
        import('../../../../.vowen/scripts/external-tools/manager.mts'),
        import('../../../../.vowen/scripts/setup/ecosystems.mts'),
      ])
      const ensured = await ensureTool('oxipng')
      if (ensured.available && ensured.binPath) {
        return ensured.binPath
      }
      if (defaultCommandExists('oxipng')) {
        return 'oxipng'
      }
    } catch {
      // Oxipng is best-effort; fall back cleanly to Slimdeer when unavailable.
    }
    return undefined
  })())
}

async function createDefaultOxipngRunner(): Promise<RasterRunner | undefined> {
  const binary = await resolveOxipngBinary()
  if (!binary) {
    return undefined
  }
  return (args, directory) =>
    spawnSync(binary, args, {
      cwd: directory,
      stdio: 'pipe',
      timeout: 120_000,
    })
}

async function resolveOxipngRunner(options: {
  run?: RasterRunner | undefined
  runOxipng?: RasterRunner | undefined
}): Promise<RasterRunner | undefined> {
  if (options.runOxipng) {
    return options.runOxipng
  }
  if (options.run) {
    return undefined
  }
  return createDefaultOxipngRunner()
}

export function readOxipngConfigVersion(root: string): string {
  try {
    const parsed = JSON.parse(
      readFileSync(path.join(root, '.config/external-tools.json'), 'utf8'),
    ) as { tools?: Record<string, { version?: unknown }> }
    const version = parsed.tools?.oxipng?.version
    return typeof version === 'string' && version.length > 0
      ? version
      : 'unknown'
  } catch {
    return 'unknown'
  }
}

async function evaluateOxipngCandidate(
  inputFile: string,
  candidateName: string,
  oxipngRunner: RasterRunner,
  sizeLimit: number,
  target: number,
  tool: 'oxipng' | 'slimdeer+oxipng',
  ctx: CandidateContext,
): Promise<EvaluatedCandidate | undefined> {
  const candidate = path.join(ctx.stage, candidateName)
  const result = oxipngRunner(
    ['-o', '4', '--strip', 'safe', '--out', candidate, inputFile],
    ctx.cwd,
  )
  if (result.status !== 0 || result.error) {
    return undefined
  }
  let afterBytes: number
  try {
    afterBytes = ctx.sizeOf(candidate)
  } catch {
    return undefined
  }
  if (afterBytes >= sizeLimit) {
    return undefined
  }
  const appearance = await loadAppearance()
  const similarity = await (ctx.compare ?? appearance.compareImageAppearance)(
    ctx.source,
    candidate,
  )
  if (!appearance.imageSimilarityPasses(similarity)) {
    ctx.onUnsafeCandidate()
    return undefined
  }
  return { tool, candidate, afterBytes, target, similarity }
}

async function collectPngCandidates(
  targets: readonly number[],
  slimdeerRunner: RasterRunner,
  oxipngRunner: RasterRunner | undefined,
  ctx: CandidateContext,
): Promise<EvaluatedCandidate[]> {
  const candidates: EvaluatedCandidate[] = []
  if (oxipngRunner) {
    const lossless = await evaluateOxipngCandidate(
      ctx.source,
      'candidate-oxipng.png',
      oxipngRunner,
      ctx.beforeBytes,
      100,
      'oxipng',
      ctx,
    )
    if (lossless) {
      candidates.push(lossless)
    }
  }
  const slimdeer = await findBestSlimdeerCandidate(targets, slimdeerRunner, ctx)
  if (slimdeer) {
    candidates.push(slimdeer)
    if (oxipngRunner) {
      const recompressed = await evaluateOxipngCandidate(
        slimdeer.candidate,
        'candidate-slimdeer-oxipng.png',
        oxipngRunner,
        slimdeer.afterBytes,
        slimdeer.target,
        'slimdeer+oxipng',
        ctx,
      )
      if (recompressed) {
        candidates.push(recompressed)
      }
    }
  }
  return candidates
}

export interface PngOptimizeOptions extends RasterOptimizeOptions {
  runOxipng?: RasterRunner | undefined
}

export async function optimizePngAsset(
  file: string,
  options: PngOptimizeOptions = {},
): Promise<ImageOptimizationResult> {
  const oxipngRunner = await resolveOxipngRunner(options)
  return withRasterStage(file, options, (ctx, targets, slimdeerRunner) =>
    collectPngCandidates(targets, slimdeerRunner, oxipngRunner, ctx),
  )
}
