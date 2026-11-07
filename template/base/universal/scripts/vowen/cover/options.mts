/**
 * @file Parse coverage modes and preserve test-runner arguments.
 */
import {
  COVERAGE_BASELINE_HEADROOM_RATIO,
  COVERAGE_EXPIRY_VALUES,
  normalizeCoverageExpiry,
} from '../constants/test-budget.mts'
import { parseArgs } from 'node:util'
import { extractLane } from '../test-runner/cli-args.mts'
import type { TestLane } from '../constants/test-budget.mts'
import { hasRuntimeProfiling } from '../test/runtime/profiling.mts'
import { MAX_CAPACITY_TIMEOUT_MS } from '../test/runtime/budget.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export const COVERAGE_MODE_FLAGS = [
  '--code-only',
  '--type-only',
  '--summary',
  '--measure',
]

export function parseCoverageMaximum(
  value: unknown,
): number | 'auto' | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value === 'string' && value.toLowerCase() === 'auto') {
    return 'auto'
  }
  const maximum = Number(value)
  if (
    typeof value !== 'string' ||
    !/^\d+$/u.test(value) ||
    !Number.isSafeInteger(maximum) ||
    maximum <= 0 ||
    maximum > MAX_CAPACITY_TIMEOUT_MS
  ) {
    throw new Error(
      `Coverage maximum is invalid. Where: --max-ms. Saw: ${String(value)}; wanted auto or a positive integer through ${MAX_CAPACITY_TIMEOUT_MS}. Fix: provide milliseconds or auto.`,
    )
  }
  return maximum
}

export function extractCoverageMaximum(args: string[]) {
  const { tokens, values } = parseArgs({
    args,
    options: { 'max-ms': { type: 'string' }, expires: { type: 'string' } },
    strict: false,
    allowPositionals: true,
    tokens: true,
  })
  const indices = new Set<number>()
  const names = new Set<string>()
  for (const token of tokens) {
    if (
      token.kind !== 'option' ||
      (token.name !== 'expires' && token.name !== 'max-ms')
    ) {
      continue
    }
    if (names.has(token.name)) {
      throw new Error(
        `Coverage option is repeated. Where: --${token.name}. Saw: multiple values; wanted one value. Fix: supply the option once.`,
      )
    }
    names.add(token.name)
    indices.add(token.index)
    if (!token.inlineValue) {
      indices.add(token.index + 1)
    }
  }
  return {
    __proto__: null,
    maximum: parseCoverageMaximum(values['max-ms']),
    expires: normalizeCoverageExpiry(values.expires),
    expiresSpecified: names.has('expires'),
    rest: args.flatMap((arg, index) => (indices.has(index) ? [] : [arg])),
  }
}

export function coveragePassthroughArgs(args: string[]): string[] {
  return extractLane(extractCoverageMaximum(args).rest).rest.filter(
    arg => !COVERAGE_MODE_FLAGS.includes(arg),
  )
}

export function coverageBaselineLane(
  config: { autoBudget: boolean },
  lane: TestLane | undefined,
): TestLane | undefined {
  const opts = { __proto__: null, ...config } as typeof config
  return opts.autoBudget ? lane : undefined
}

export function parseCoverageOptions(args: string[]) {
  const { maximum, rest, expires, expiresSpecified } =
    extractCoverageMaximum(args)
  const autoBudget = maximum === 'auto'
  if (expiresSpecified && !autoBudget) {
    throw new Error(
      'Coverage expiry requires a saved allowance. Where: --expires. Saw: no automatic budget; wanted --max-ms auto. Fix: use expiry with automatic budgeting.',
    )
  }
  if (maximum !== undefined && !extractLane(args).lane) {
    throw new Error(
      'Coverage maximum requires a lane. Where: coverage arguments. Saw: --max-ms without --lane; wanted fast, mid, or slow. Fix: select the lane to budget.',
    )
  }
  const { values } = parseArgs({
    args: rest,
    options: {
      'code-only': { type: 'boolean', default: false },
      'type-only': { type: 'boolean', default: false },
      summary: { type: 'boolean', default: false },
      measure: { type: 'boolean', default: false },
    },
    strict: false,
  })
  if (
    autoBudget &&
    (values['type-only'] ||
      coveragePassthroughArgs(args).length ||
      hasRuntimeProfiling([
        ...process.execArgv,
        getEnvValue('NODE_OPTIONS') ?? '',
      ]))
  ) {
    throw new Error(
      'Coverage baseline requires an unfiltered measurement. Where: coverage arguments. Saw: missing measurement lane or extra test arguments; wanted --max-ms auto --lane fast|mid|slow. Fix: use the complete lane without overrides.',
    )
  }
  if (typeof maximum === 'number' && (values.measure || values['type-only'])) {
    throw new Error(
      'Coverage maximum conflicts with the selected mode. Where: coverage arguments. Saw: a numeric maximum with --measure or --type-only; wanted ordinary runtime coverage. Fix: remove the conflicting mode.',
    )
  }
  return {
    __proto__: null,
    ...values,
    measure: values.measure === true || autoBudget,
    autoBudget,
    expires,
    maxMs: typeof maximum === 'number' ? maximum : undefined,
  }
}

export const COVERAGE_HELP = `Usage: node scripts/vowen/cover/run.mts [flags]

  A successful full coverage run refreshes the repository coverage badge.

  KEEL_DEBUG=1 DEBUG=keel:cover  show diagnostic progress and phase timings

  --code-only  run only code coverage, skip type coverage
  --type-only  run only type coverage
  --summary    hide the detailed v8 table, show only the summary
  --lane fast|mid|slow  run one speed lane in a separate artifact directory
  --measure --lane <lane>  time JavaScript coverage to completion; diagnostic artifacts only, no suite deadline
  --max-ms <milliseconds>  set the runtime deadline for this run without saving it
  --max-ms auto --lane <lane>  measure and save a successful complete measurement with ${COVERAGE_BASELINE_HEADROOM_RATIO * 100}% headroom as an allowance; no test overrides
  --expires ${COVERAGE_EXPIRY_VALUES.join('|')}  expiry for auto budgeting; auto (one month) is the default; values ignore case`
