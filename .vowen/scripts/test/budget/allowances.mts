import { readFileSync } from 'node:fs'

import type {
  CoverageBudgetAllowance,
  CoverageBudgetPolicy,
} from '../../cover/budget-allowances.mts'
import { resolveCoverageBudgets } from '../../cover/budget-allowances.mts'
import type { TestLane } from '../../constants/test-budget.mts'
import { coverConfigPath } from '../../cover/discovery.mts'

export type TestBudgetAllowance = CoverageBudgetAllowance
export type TestBudgetPolicy = CoverageBudgetPolicy

function testBudgetObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function resolveTestBudgets(
  options?:
    | {
        allowances?: unknown | undefined
        configuredFast?: number | undefined
        today?: string | undefined
      }
    | undefined,
): TestBudgetPolicy {
  return resolveCoverageBudgets(options)
}

export function readTestBudgets(
  repoRoot: string,
  options: { renewLane?: TestLane | undefined } = {},
): TestBudgetPolicy {
  const opts = { __proto__: null, ...options } as typeof options
  const filename = coverConfigPath(repoRoot)
  if (filename === undefined) {
    return resolveTestBudgets()
  }
  const settings: unknown = JSON.parse(readFileSync(filename, 'utf8'))
  if (!testBudgetObject(settings)) {
    throw new Error(
      'Test budget configuration is invalid. Where: repository configuration. Saw: a non-object value; wanted an object. Fix: repair the member configuration and rerun the test gate.',
    )
  }
  const vitest = settings['vitest']
  if (vitest !== undefined && !testBudgetObject(vitest)) {
    throw new Error(
      'Test budget configuration is invalid. Where: vitest configuration. Saw: a non-object value; wanted an object. Fix: repair vitest configuration and rerun the test gate.',
    )
  }
  let allowances = vitest?.['budgetAllowances']
  if (opts.renewLane && testBudgetObject(allowances)) {
    const renewed = { ...allowances }
    delete renewed[opts.renewLane]
    allowances = renewed
  }
  return resolveTestBudgets({
    allowances,
    configuredFast:
      typeof vitest?.['testBudgetMs'] === 'number'
        ? vitest['testBudgetMs']
        : undefined,
  })
}
