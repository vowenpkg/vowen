import { extractCoverageMaximum } from './options.mts'
import path from 'node:path'
import process from 'node:process'
import { extractLane } from '../test-runner/cli-args.mts'
import type { TestLane } from '../constants/test-budget.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export interface CoverageScopeOptions {
  inherited?: string | undefined
}

export function resolveCoverageScope(
  argv: readonly string[],
  options?: CoverageScopeOptions | undefined,
): TestLane | undefined {
  const opts = { __proto__: null, ...options } as CoverageScopeOptions
  const lane =
    (path.basename(argv[1] ?? '') === 'run.mts'
      ? extractLane(argv.slice(2)).lane
      : undefined) ?? opts.inherited
  if (
    lane !== undefined &&
    lane !== 'fast' &&
    lane !== 'mid' &&
    lane !== 'slow'
  ) {
    throw new Error('Invalid coverage lane; expected fast, mid, or slow')
  }
  return lane
}

export const COVERAGE_SCOPE = resolveCoverageScope(process.argv, {
  inherited: getEnvValue('KEEL_COVER_LANE'),
})

export function resolveCoverageMeasurement(argv: readonly string[]): boolean {
  const requested =
    path.basename(argv[1] ?? '') === 'run.mts' &&
    (argv.includes('--measure') ||
      extractCoverageMaximum(argv.slice(2)).maximum === 'auto')
  if (requested && !extractLane(argv.slice(2)).lane) {
    throw new Error('Coverage measurement requires --lane fast, mid, or slow.')
  }
  return requested
}

export const COVERAGE_MEASUREMENT = resolveCoverageMeasurement(process.argv)
if (COVERAGE_MEASUREMENT) {
  process.env['KEEL_COVER_MEASURE'] = '1'
}

export const COVERAGE_MEASUREMENT_ARTIFACTS =
  COVERAGE_MEASUREMENT || getEnvValue('KEEL_COVER_MEASURE') === '1'

export function coverageOutputSegments(
  lane: TestLane | undefined,
  options: { measurement?: boolean | undefined } = {},
): string[] {
  const opts = { __proto__: null, ...options } as typeof options
  return [
    'coverage',
    ...(opts.measurement ? ['measurement'] : []),
    ...(lane ? [`lane-${lane}`] : []),
  ]
}
