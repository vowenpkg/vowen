import { mkdtempSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '../../../../.vowen/scripts/fs/safe.mts'
import { spawnSync } from '../../../../.vowen/scripts/process/child-process.mts'
import type * as AppearanceModule from '../../../../.vowen/scripts/gen/images/appearance.mts'

export const RASTER_QUALITY_TARGETS = [70, 75, 80, 85, 90, 95, 100] as const

let appearanceModule: Promise<typeof AppearanceModule> | undefined

export function loadAppearance() {
  return (appearanceModule ??=
    import('../../../../.vowen/scripts/gen/images/appearance.mts'))
}

export type RasterRunner = (
  args: readonly string[],
  cwd: string,
) => {
  readonly status: number | null
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
  readonly error?: Error | undefined
}

export type ImageOptimizationTool = 'oxipng' | 'slimdeer' | 'slimdeer+oxipng'

export interface ImageOptimizationResult {
  readonly path: string
  readonly status: 'optimized' | 'unchanged' | 'unsafe'
  readonly beforeBytes: number
  readonly afterBytes: number
  readonly target?: number | undefined
  readonly tool?: ImageOptimizationTool | undefined
}

export interface EvaluatedCandidate {
  readonly tool: ImageOptimizationTool
  readonly candidate: string
  readonly afterBytes: number
  readonly target: number
  readonly similarity: AppearanceModule.ImageSimilarity
}

export interface CandidateContext {
  readonly file: string
  readonly source: string
  readonly stage: string
  readonly cwd: string
  readonly beforeBytes: number
  readonly sizeOf: (file: string) => number
  readonly compare?: typeof AppearanceModule.compareImageAppearance | undefined
  readonly onUnsafeCandidate: () => void
}

export interface RasterOptimizeOptions {
  fix?: boolean | undefined
  targets?: readonly number[] | undefined
  compare?: typeof AppearanceModule.compareImageAppearance | undefined
  run?: RasterRunner | undefined
  tempDirectory?: string | undefined
  cwd?: string | undefined
  replace?: (candidate: string, source: string) => void
  size?: (file: string) => number
}

export function createDefaultSlimdeerRunner(): RasterRunner {
  return (args, directory) =>
    spawnSync(
      process.execPath,
      [
        path.resolve(
          directory,
          'node_modules/oxlint-plugin-slimdeer/bin/slimdeer.js',
        ),
        ...args,
      ],
      { cwd: directory, stdio: 'pipe', timeout: 120_000 },
    )
}

function candidateQualityScore(candidate: EvaluatedCandidate): number {
  return Math.min(candidate.similarity.rgb, candidate.similarity.alpha)
}

function isBetterCandidate(
  challenger: EvaluatedCandidate,
  incumbent: EvaluatedCandidate,
): boolean {
  // Every candidate has passed Vowen's visual gate (RGB >= 0.99, Alpha >= 0.99,
  // pixelDiffs === 0). Among visually safe candidates, smallest wins; byte ties
  // break in favor of higher visual fidelity and then lossless oxipng.
  if (challenger.afterBytes !== incumbent.afterBytes) {
    return challenger.afterBytes < incumbent.afterBytes
  }
  const challengerMin = candidateQualityScore(challenger)
  const incumbentMin = candidateQualityScore(incumbent)
  if (challengerMin !== incumbentMin) {
    return challengerMin > incumbentMin
  }
  const challengerSum = challenger.similarity.rgb + challenger.similarity.alpha
  const incumbentSum = incumbent.similarity.rgb + incumbent.similarity.alpha
  if (challengerSum !== incumbentSum) {
    return challengerSum > incumbentSum
  }
  if (challenger.tool === 'oxipng' && incumbent.tool !== 'oxipng') {
    return true
  }
  if (incumbent.tool === 'oxipng' && challenger.tool !== 'oxipng') {
    return false
  }
  return challenger.target > incumbent.target
}

export function pickBestCandidate(
  candidates: readonly EvaluatedCandidate[],
): EvaluatedCandidate | undefined {
  let best: EvaluatedCandidate | undefined
  for (const candidate of candidates) {
    if (!best || isBetterCandidate(candidate, best)) {
      best = candidate
    }
  }
  return best
}

export async function evaluateSlimdeerTarget(
  target: number,
  runner: RasterRunner,
  ctx: CandidateContext,
): Promise<EvaluatedCandidate | undefined> {
  const candidate = path.join(
    ctx.stage,
    `candidate-${target}${path.extname(ctx.source).toLowerCase()}`,
  )
  const result = runner(
    [ctx.source, '-o', candidate, '--target', String(target)],
    ctx.cwd,
  )
  if (result.status !== 0 || result.error) {
    const detail = String(result.stderr || result.error?.message || '').trim()
    throw new Error(
      `Slimdeer could not encode ${ctx.file} at quality ${target}: ${detail}`,
    )
  }
  const afterBytes = ctx.sizeOf(candidate)
  if (afterBytes >= ctx.beforeBytes) {
    return undefined
  }
  // Vowen's pixel and channel gate decides safety; Slimdeer's score only sets
  // an encoding target and is never treated as proof of unchanged appearance.
  const appearance = await loadAppearance()
  const similarity = await (ctx.compare ?? appearance.compareImageAppearance)(
    ctx.source,
    candidate,
  )
  if (!appearance.imageSimilarityPasses(similarity)) {
    ctx.onUnsafeCandidate()
    return undefined
  }
  return { tool: 'slimdeer', candidate, afterBytes, target, similarity }
}

export async function findBestSlimdeerCandidate(
  targets: readonly number[],
  runner: RasterRunner,
  ctx: CandidateContext,
): Promise<EvaluatedCandidate | undefined> {
  for (const target of targets) {
    const safeCandidate = await evaluateSlimdeerTarget(target, runner, ctx)
    if (safeCandidate) {
      return safeCandidate
    }
  }
  return undefined
}

export function finalizeRasterResult(
  file: string,
  source: string,
  beforeBytes: number,
  winner: EvaluatedCandidate | undefined,
  unsafeSmallerCandidate: boolean,
  options: {
    fix?: boolean | undefined
    replace?: (candidate: string, source: string) => void
  },
): ImageOptimizationResult {
  if (!winner) {
    return {
      path: file,
      status: unsafeSmallerCandidate ? 'unsafe' : 'unchanged',
      beforeBytes,
      afterBytes: beforeBytes,
    }
  }
  if (options.fix) {
    ;(options.replace ?? renameSync)(winner.candidate, source)
  }
  return {
    path: file,
    status: options.fix ? 'optimized' : 'unchanged',
    beforeBytes,
    afterBytes: winner.afterBytes,
    target: winner.target,
    tool: winner.tool,
  }
}

export async function withRasterStage(
  file: string,
  options: RasterOptimizeOptions,
  collect: (
    ctx: CandidateContext,
    targets: readonly number[],
    slimdeerRunner: RasterRunner,
  ) => Promise<EvaluatedCandidate[]>,
): Promise<ImageOptimizationResult> {
  const source = path.resolve(file)
  const sizeOf = options.size ?? (value => statSync(value).size)
  const beforeBytes = sizeOf(source)
  const stageParent = options.tempDirectory ?? path.dirname(source)
  const stage = mkdtempSync(path.join(stageParent, '.vowen-image-'))
  const cwd = options.cwd ?? process.cwd()
  const runner = options.run ?? createDefaultSlimdeerRunner()
  try {
    const targets = options.targets ?? RASTER_QUALITY_TARGETS
    let unsafeSmallerCandidate = false
    const candidates = await collect(
      {
        file,
        source,
        stage,
        cwd,
        beforeBytes,
        sizeOf,
        compare: options.compare,
        onUnsafeCandidate: () => {
          unsafeSmallerCandidate = true
        },
      },
      targets,
      runner,
    )
    return finalizeRasterResult(
      file,
      source,
      beforeBytes,
      pickBestCandidate(candidates),
      unsafeSmallerCandidate,
      options,
    )
  } finally {
    safeDeleteSync(stage, { allowedDirs: [stageParent] })
  }
}
