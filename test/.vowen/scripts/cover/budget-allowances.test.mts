import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  COVER_BUDGET_MS,
  LANE_BUDGET_MS,
} from '../../../../.vowen/scripts/constants/test-budget.mts'
import {
  coverageRunBudgetMs,
  createCoverageBudgetAllowance,
  currentCoverageDate,
  readCoverageBudgets,
  resolveCoverageBudgets,
} from '../../../../.vowen/scripts/cover/budget-allowances.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-budget-allowances-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeRepoConfig(repoRoot: string, value: unknown): void {
  const configDir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(path.join(configDir, 'vowen.json'), JSON.stringify(value))
}

test('currentCoverageDate formats UTC ISO YYYY-MM-DD date', () => {
  const today = currentCoverageDate()
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/u)
})

test('resolveCoverageBudgets returns base lane budgets when allowances are omitted', () => {
  const policy = resolveCoverageBudgets({ today: '2026-06-15' })
  assert.deepEqual(policy, {
    baseMs: {
      fast: LANE_BUDGET_MS['fast'],
      mid: LANE_BUDGET_MS['mid'],
      slow: LANE_BUDGET_MS['slow'],
    },
    effectiveMs: {
      fast: LANE_BUDGET_MS['fast'],
      mid: LANE_BUDGET_MS['mid'],
      slow: LANE_BUDGET_MS['slow'],
    },
    allowances: {},
  })

  const customFast = resolveCoverageBudgets({
    configuredFast: 4000,
    today: '2026-06-15',
  })
  assert.equal(customFast.baseMs.fast, 4000)
  assert.equal(customFast.effectiveMs.fast, 4000)
})

test('resolveCoverageBudgets validates today and allowance map shapes', () => {
  assert.throws(
    () =>
      resolveCoverageBudgets({
        today: 123 as unknown as string,
      }),
    { message: /a date that is not a YYYY-MM-DD string/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        today: '2026-02-30',
      }),
    { message: /invalid calendar date "2026-02-30"/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: ['fast'],
        today: '2026-06-15',
      }),
    { message: /a non-object allowance map/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: { unknown: {} },
        today: '2026-06-15',
      }),
    { message: /unknown lane "unknown"/ },
  )
})

test('resolveCoverageBudgets validates allowance fields, bounds, reasons, receipts, and dates', () => {
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: { fast: null },
        today: '2026-06-15',
      }),
    { message: /a non-object allowance/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: 'slow',
            created: '2026-06-01',
            expires: '2026-07-01',
            extra: true,
          },
        },
        today: '2026-06-15',
      }),
    { message: /unknown allowance fields/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: LANE_BUDGET_MS['fast'],
            reason: 'not higher than base',
            created: '2026-06-01',
            expires: '2026-07-01',
          },
        },
        today: '2026-06-15',
      }),
    { message: /a maximum outside/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: COVER_BUDGET_MS.ci + 1,
            reason: 'too high',
            created: '2026-06-01',
            expires: '2026-07-01',
          },
        },
        today: '2026-06-15',
      }),
    { message: /a maximum outside/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: '   ',
            created: '2026-06-01',
            expires: '2026-07-01',
          },
        },
        today: '2026-06-15',
      }),
    { message: /an empty reason/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: 'valid reason',
            created: '2026-06-01',
            expires: '2026-07-01',
            measuredMs: 25_000,
          },
        },
        today: '2026-06-15',
      }),
    { message: /an invalid measured maximum/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: 'valid reason',
            created: '2026-06-01',
            expires: '2026-07-01',
            node: '',
          },
        },
        today: '2026-06-15',
      }),
    { message: /an invalid node receipt/ },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: 'valid reason',
            created: '2026-06-20',
            expires: '2026-07-01',
          },
        },
        today: '2026-06-15',
      }),
    {
      message:
        /dates 2026-06-20 through 2026-07-01 evaluated on 2026-06-15 UTC/,
    },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: 'valid reason',
            created: '2026-05-01',
            expires: '2026-06-01',
          },
        },
        today: '2026-06-15',
      }),
    {
      message:
        /dates 2026-05-01 through 2026-06-01 evaluated on 2026-06-15 UTC/,
    },
  )
  assert.throws(
    () =>
      resolveCoverageBudgets({
        allowances: {
          fast: {
            maxMs: 20_000,
            reason: 'valid reason',
            created: '2026-06-01',
            expires: '2026-07-02',
          },
        },
        today: '2026-06-15',
      }),
    {
      message:
        /dates 2026-06-01 through 2026-07-02 evaluated on 2026-06-15 UTC/,
    },
  )
})

test('resolveCoverageBudgets accepts valid timed and never-expiring allowances with receipts', () => {
  const policy = resolveCoverageBudgets({
    today: '2026-06-15',
    allowances: {
      fast: {
        maxMs: 18_000,
        reason: '  measured fast spike  ',
        created: '2026-06-01',
        expires: '2026-07-01',
        measuredMs: 16_500,
        node: 'v24.0.0',
        platform: 'darwin',
        runId: '12345',
      },
      mid: {
        maxMs: 45_000,
        reason: 'permanent mid allowance',
        created: '2025-01-01',
        expires: 'never',
      },
    },
  })

  assert.deepEqual(policy.allowances.fast, {
    maxMs: 18_000,
    reason: 'measured fast spike',
    created: '2026-06-01',
    expires: '2026-07-01',
    measuredMs: 16_500,
    node: 'v24.0.0',
    platform: 'darwin',
    runId: '12345',
  })
  assert.equal(policy.effectiveMs.fast, 18_000)
  assert.equal(policy.effectiveMs.mid, 45_000)
  assert.equal(policy.effectiveMs.slow, LANE_BUDGET_MS['slow'])
})

test('readCoverageBudgets handles missing config, malformed shapes, renewLane, and vitest testBudgetMs', t => {
  const missingRepo = makeTempRepo(t)
  const defaults = readCoverageBudgets(missingRepo)
  assert.deepEqual(defaults.allowances, {})
  assert.equal(defaults.baseMs.fast, LANE_BUDGET_MS['fast'])

  const nonObjectRepo = makeTempRepo(t)
  writeRepoConfig(nonObjectRepo, [])
  assert.throws(() => readCoverageBudgets(nonObjectRepo), {
    message: /a non-object repository configuration/,
  })

  const badCoverRepo = makeTempRepo(t)
  writeRepoConfig(badCoverRepo, { cover: 'bad' })
  assert.throws(() => readCoverageBudgets(badCoverRepo), {
    message: /a non-object cover configuration/,
  })

  const renewRepo = makeTempRepo(t)
  writeRepoConfig(renewRepo, {
    vitest: { testBudgetMs: 6000 },
    cover: {
      budgetAllowances: {
        fast: {
          maxMs: 15_000,
          reason: 'expired fast allowance',
          created: '2020-01-01',
          expires: '2020-02-01',
        },
        mid: {
          maxMs: 40_000,
          reason: 'never expires',
          created: '2020-01-01',
          expires: 'never',
        },
      },
    },
  })

  assert.throws(() => readCoverageBudgets(renewRepo), {
    message: /dates 2020-01-01 through 2020-02-01/,
  })
  const renewed = readCoverageBudgets(renewRepo, { renewLane: 'fast' })
  assert.equal(renewed.baseMs.fast, 6000)
  assert.equal(renewed.effectiveMs.fast, 6000)
  assert.equal(renewed.effectiveMs.mid, 40_000)

  const minimalRepo = makeTempRepo(t)
  writeRepoConfig(minimalRepo, { vitest: 'invalid' })
  const minimal = readCoverageBudgets(minimalRepo, { renewLane: 'fast' })
  assert.equal(minimal.baseMs.fast, LANE_BUDGET_MS['fast'])
  assert.deepEqual(minimal.allowances, {})
})

test('createCoverageBudgetAllowance supports default and never expiry plus receipts', () => {
  const dated = createCoverageBudgetAllowance(18_000, '  ci timing  ', {
    today: '2026-01-31',
    measuredMs: 15_000,
    node: 'v24.0.0',
    platform: 'linux',
    runId: '999',
  })
  assert.deepEqual(dated, {
    maxMs: 18_000,
    reason: 'ci timing',
    created: '2026-01-31',
    expires: '2026-02-28',
    measuredMs: 15_000,
    node: 'v24.0.0',
    platform: 'linux',
    runId: '999',
  })

  const neverExpiring = createCoverageBudgetAllowance(25_000, 'permanent', {
    expires: 'never',
  })
  assert.equal(neverExpiring.created, currentCoverageDate())
  assert.equal(neverExpiring.expires, 'never')
})

test('coverageRunBudgetMs adds lane increases and caps at CI ceiling', () => {
  const policy = resolveCoverageBudgets({
    configuredFast: 8000,
    today: '2026-06-15',
    allowances: {
      fast: {
        maxMs: 12_000,
        reason: 'fast',
        created: '2026-06-01',
        expires: 'never',
      },
      slow: {
        maxMs: 90_000,
        reason: 'slow',
        created: '2026-06-01',
        expires: 'never',
      },
    },
  })

  // Total increase: (12_000 - 8_000) + 0 + (90_000 - 60_000) = 34_000
  assert.equal(coverageRunBudgetMs(policy, 100_000), 134_000)
  // Single lane increase: fast only = 4_000
  assert.equal(coverageRunBudgetMs(policy, 100_000, { lane: 'fast' }), 104_000)
  // Capped at COVER_BUDGET_MS.ci
  assert.equal(
    coverageRunBudgetMs(policy, COVER_BUDGET_MS.ci),
    COVER_BUDGET_MS.ci,
  )
})
