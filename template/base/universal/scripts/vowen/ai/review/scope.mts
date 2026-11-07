import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export type FrozenReviewScope = {
  readonly baseRef: string
  readonly baseSha: string
  readonly headSha: string
  readonly mergeBase: string
  readonly range: string
}

export type ReviewGit = (
  args: readonly string[],
  cwd?: string | undefined,
) => Promise<string>

export type ReviewDimension = 'security' | 'database' | 'performance'

export function riskDimensions(
  files: readonly string[],
): readonly ReviewDimension[] {
  const paths = files.map(file => {
    const segments = normalizePath(file.toLowerCase()).split('/')
    const filename = segments.at(-1) ?? ''
    const stem = filename.replace(/\.[^.]+$/u, '')
    return { segments, stem, filename }
  })
  const dimensions = new Set<ReviewDimension>()
  if (
    paths.some(
      ({ segments, stem }) =>
        segments.some(segment =>
          [
            'auth',
            'credential',
            'crypto',
            'permission',
            'policy',
            'security',
            'token',
          ].includes(segment),
        ) ||
        [
          'auth',
          'credential',
          'crypto',
          'permission',
          'policy',
          'security',
          'token',
        ].includes(stem),
    )
  ) {
    dimensions.add('security')
  }
  if (
    paths.some(
      ({ segments, filename, stem }) =>
        segments.some(segment =>
          ['database', 'db', 'migration', 'migrations'].includes(segment),
        ) ||
        filename.endsWith('.sql') ||
        ['database', 'db', 'migration', 'migrations'].includes(stem),
    )
  ) {
    dimensions.add('database')
  }
  if (
    paths.some(
      ({ segments, stem }) =>
        segments.some(segment =>
          [
            'benchmark',
            'benchmarks',
            'compiler',
            'parser',
            'performance',
            'wasm',
          ].includes(segment),
        ) ||
        ['benchmark', 'compiler', 'parser', 'performance', 'wasm'].includes(
          stem,
        ),
    )
  ) {
    dimensions.add('performance')
  }
  return [...dimensions]
}

export async function freezeReviewScope(
  baseRef: string,
  headSha: string,
  git: ReviewGit,
  cwd?: string | undefined,
): Promise<FrozenReviewScope> {
  const baseSha = await git(['rev-parse', `${baseRef}^{commit}`], cwd)
  const mergeBase = await git(['merge-base', baseSha, headSha], cwd)
  return {
    baseRef,
    baseSha,
    headSha,
    mergeBase,
    range: `${mergeBase}..${headSha}`,
  }
}
import type { ReviewFinding } from './findings.mts'
import type { ReviewReport } from './jev/reporting.mts'
import type { searchReviewVariants } from './variants.mts'

export type ReviewArgs = {
  readonly base: string | undefined
  readonly descriptionFile: string | undefined
  readonly dryRun: boolean
  readonly head: string | undefined
  readonly json: boolean
  readonly output: string | undefined
  readonly pr: number | undefined
  readonly send: boolean
}

export type ReviewChecks = ReadonlyArray<{
  readonly name: string
  readonly state: string
}>

export type ReviewScopeBase = FrozenReviewScope & {
  readonly branch: string
  readonly checks: ReviewChecks
  readonly headRef: string
  readonly pr: { readonly number: number; readonly url: string } | undefined
  readonly repository: string
}

export type ReviewScope = ReviewScopeBase & {
  readonly diffDigest: string
  readonly privacyPolicyVersion: string
}

export type ReviewResult = {
  readonly status:
    | 'complete'
    | 'complete-with-gaps'
    | 'consent-required'
    | 'unavailable'
    | 'dry-run'
    | 'prepared'
  readonly scope: ReviewScope
  readonly gate: ReviewReport | undefined
  readonly findings: readonly ReviewFinding[]
  readonly gaps: readonly string[]
  readonly reportPath: string | undefined
  readonly packetPath?: string | undefined
  readonly variants?:
    | ReadonlyArray<{
        readonly findingId: string
        readonly matches: Awaited<
          ReturnType<typeof searchReviewVariants>
        >['matches']
        readonly gaps: readonly string[]
        readonly coverageComplete: boolean
      }>
    | undefined
  readonly models?:
    | ReadonlyArray<{
        readonly requested: string | undefined
        readonly served: string | undefined
      }>
    | undefined
}

export type ReviewModel = {
  readonly requested: string | undefined
  readonly served: string | undefined
}

export type ReviewBackendResult = {
  readonly available: boolean
  readonly output: string
  readonly requestedModel: string | undefined
  readonly servedModel: string | undefined
  readonly reason: string | undefined
}

export type ReviewBackend = (
  prompt: string,
  options: {
    readonly stage: 'finder' | 'verifier' | 'rebuttal'
    readonly timeoutMs: number
  },
) => Promise<ReviewBackendResult>

export type ReviewRuntime = {
  readonly backend?: ReviewBackend | undefined
  readonly gate?:
    | ((input: {
        readonly description: string
        readonly files: ReadonlyArray<{
          readonly path: string
          readonly patch: string
        }>
        readonly signal: AbortSignal
      }) => Promise<ReviewReport>)
    | undefined
}
