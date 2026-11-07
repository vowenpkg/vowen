/*
 * @file Canonical wall-clock budgets for the test tiers — the single keel
 *   source of truth for how long a run may take before its runner fails fast.
 *
 *   Every number lives here once and every enforcement point imports it: the
 *   config schema takes the fast-lane budget as the `vitest.testBudgetMs`
 *   maximum, `test.mts` arms a watchdog per lane, and `cover/run.mts` arms the
 *   whole-run one. A repo may tune its permanent fast lane down. Coverage can
 *   consume an explicit, expiring allowance from cover.budgetAllowances.
 *
 *   A ceiling doubles as its default. A default below the ceiling would invite
 *   a repo to spend the gap, and the gap is the thing being removed: a suite
 *   that wants longer than its lane belongs in a slower lane, not on a bigger
 *   number.
 *
 *   Over budget is over budget. A run that trips one of these is not good, and
 *   the runner does not care whether it hung, spawned a child per assertion, or
 *   is honestly heavy — those are diagnoses for the author, not grades. There
 *   is no separate allowance for a stall.
 *
 *   The budgets are per SCOPE because that is where a number means something.
 *   `cover/run.mts` runs the main and isolated suites together, so it gets its own
 *   ceiling rather than the fast lane's.
 *
 *   Instrumented and plain runs share these targets. A dated coverage allowance
 *   records its measured maximum and reason without changing the target or
 *   plain-test limit. Expired allowances fail before execution.
 *
 *   INVARIANT: the whole-run budget exceeds the sum of the default lane budgets, so a
 *   slow lane trips its own ceiling first and the run-wide one only catches
 *   what the lanes cannot see. `test-budget.test.mts` asserts it.
 */

import {
  MILLISECONDS_PER_MINUTE,
  MILLISECONDS_PER_SECOND,
} from '@fleet/lib-stable/constants/time'
import { isCI } from '@fleet/lib-stable/env/ci'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Wall-clock budget for each speed lane, in milliseconds, keyed by the
 * `KEEL_LANE` value `test.mts` routes on.
 *
 * Operator directive 2026-09-07. The keel had raised its own budget to
 * 900000, ninety times the fast-lane ceiling, which is how a stuck suite ran a
 * quarter of an hour before anyone heard about it.
 */
export const LANE_BUDGET_MS: Readonly<Record<string, number>> = Object.freeze({
  __proto__: null,
  // The unit tier. It answers in seconds or it is not a unit tier.
  fast: 10 * MILLISECONDS_PER_SECOND,
  // Isolated in-process suites: env-mutating, vi.mock, fs-heavy.
  mid: 30 * MILLISECONDS_PER_SECOND,
  // Integration and external-suite wrappers.
  slow: MILLISECONDS_PER_MINUTE,
} as unknown as Record<string, number>)

/**
 * The fast-lane budget, which is what `vitest.testBudgetMs` tunes and what the
 * config schema takes as its maximum.
 */
export const TEST_BUDGET_MS: number = LANE_BUDGET_MS['fast']!

export const COVERAGE_BASELINE_HEADROOM_RATIO = 0.05

export const COVERAGE_EXPIRY_MODES = [
  { value: 'default', aliases: ['auto', 'yes'] },
  { value: 'never', aliases: ['no', 'infinity'] },
] as const

export const COVERAGE_EXPIRY_VALUES = Object.freeze(
  COVERAGE_EXPIRY_MODES.flatMap(option => [option.value, ...option.aliases]),
)

export type CoverageBudgetExpiry =
  (typeof COVERAGE_EXPIRY_MODES)[number]['value']

export function normalizeCoverageExpiry(value: unknown): CoverageBudgetExpiry {
  if (value === undefined) {
    return COVERAGE_EXPIRY_MODES[0].value
  }
  const normalized = typeof value === 'string' ? value.toLowerCase() : ''
  const mode = COVERAGE_EXPIRY_MODES.find(
    option =>
      option.value === normalized ||
      option.aliases.some(alias => alias === normalized),
  )
  if (mode) {
    return mode.value
  }
  throw new Error(
    `Coverage expiry is invalid. Where: --expires. Saw: an unsupported value; wanted ${COVERAGE_EXPIRY_VALUES.join(', ')}. Fix: choose an expiry mode.`,
  )
}

export type TestLane = 'fast' | 'mid' | 'slow'

export interface LaneBudgetOptions {
  configuredFast?: number | undefined
}

export function laneBudgetMs(
  lane: TestLane,
  options?: LaneBudgetOptions | undefined,
): number {
  const opts = { __proto__: null, ...options } as LaneBudgetOptions
  const { configuredFast } = opts
  return lane === 'fast' &&
    Number.isFinite(configuredFast) &&
    configuredFast! > 0
    ? Math.min(configuredFast!, TEST_BUDGET_MS)
    : LANE_BUDGET_MS[lane]!
}

export function configuredFastBudgetMs(repoRoot: string): number {
  for (const file of [
    '.config/repo/keel.json',
    '.vowen.json',
  ]) {
    const filename = path.join(repoRoot, file)
    if (!existsSync(filename)) {
      continue
    }
    try {
      const settings = JSON.parse(readFileSync(filename, 'utf8')) as {
        vitest?: { testBudgetMs?: number | undefined } | undefined
      }
      return laneBudgetMs('fast', {
        configuredFast: settings.vitest?.testBudgetMs,
      })
    } catch {
      return TEST_BUDGET_MS
    }
  }
  return TEST_BUDGET_MS
}

/**
 * Wall-clock budget for a scope that spans lanes: a whole `cover/run.mts` run,
 * a `--all` shard, an explicit file list. Every lane, both suites, under
 * coverage instrumentation.
 *
 * Split by environment because the hardware is not comparable. A workstation
 * runs this several times faster than a shared CI runner, so one number is
 * either uselessly loose locally or falsely red on CI. Set from measurement
 * rather than ambition: this is the backstop, and a backstop that fires on a
 * healthy run teaches people to ignore it. The LANE budgets above are where the
 * ratchet lives, and they are the same everywhere on purpose.
 */
export const COVER_BUDGET_MS: Readonly<Record<'ci' | 'local', number>> =
  Object.freeze({
    __proto__: null,
    ci: 10 * MILLISECONDS_PER_MINUTE,
    local: 2 * MILLISECONDS_PER_MINUTE,
  } as unknown as Record<'ci' | 'local', number>)

/**
 * The run-wide budget for THIS environment.
 *
 * `isCI()` is the keel's canonical predicate, and `run-local-ci` sets `CI`
 * too — a container run on a workstation is shaped like CI, so it earns the CI
 * budget rather than the native one. Reading the variable directly would also
 * bypass the rewire helper the predicate honours.
 */
export function coverBudgetMs(): number {
  return isCI() ? COVER_BUDGET_MS.ci : COVER_BUDGET_MS.local
}

/*
 * The floor is `exclusiveMinimum: 0` in the schema and `> 0` in the reader,
 * spelled inline at both. A budget only has to be a duration; a repo holding
 * its suite to 5ms is moving the direction this budget wants.
 */
